// Genesis CPU replay lab. Linux/x86-64, one physical host, trusted workers.
// gcc -std=gnu11 -O2 -Wall -Wextra -Werror cpu-replay.c -o replay && ./replay
// Only the two independent integer lanes below can be delegated. Both are
// live across each boundary. No memory writes, exceptions or live flags
// inside the delegated region. No arbitrary code or pointers on the wire.
// The owner remains a single point of failure. This is outside QEMU.
#include <errno.h>
#include <poll.h>
#include <inttypes.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "line %d: %s (errno %d)\n", __LINE__, #x, errno); exit(1); } } while (0)
enum { HALF=32768, ROUNDS=32 };
typedef struct {
    uint64_t epoch, lane, attempt, value;
} Packet;
typedef struct { pid_t pid; int fd; } Peer;
typedef struct {
    uint64_t epoch, version[2], pending[2];
    unsigned mask;
} Transaction;

// Fixed x86-64 block. Only the accumulator is live out.
static uint64_t block(uint64_t a) {
    unsigned count=HALF;
    __asm__ volatile(
        "1: imulq $1664525, %[a], %[a]\n"
        "addq $1013904223, %[a]\n"
        "rolq $13, %[a]\n"
        "decl %[count]\n"
        "jnz 1b"
        : [a] "+&r"(a), [count] "+&r"(count) : : "cc");
    return a;
}

static uint64_t reference(uint64_t x) {
    for (unsigned i=0; i<2*HALF; ++i) {
        x=x*1664525+1013904223;
        x=(x<<13)|(x>>51);
    }
    return x;
}

static void send_packet(int fd, Packet p) {
    CHECK(send(fd,&p,sizeof p,MSG_NOSIGNAL)==sizeof p);
}

static Peer spawn(unsigned id, int victim, int inherited) {
    int s[2];
    CHECK(socketpair(AF_UNIX,SOCK_SEQPACKET,0,s)==0);
    pid_t pid=fork();
    CHECK(pid>=0);
    if (pid==0) {
        close(s[0]);
        if (inherited>=0) close(inherited);
        Packet p;
        for (;;) {
            ssize_t n=recv(s[1],&p,sizeof p,0);
            if (!n) _exit(0);
            CHECK(n==sizeof p);
            p.value=block(p.value);
            if ((int)id==victim && p.epoch==9 && !p.attempt) {
                // Stop with partial register state before any reply.
                CHECK(kill(getpid(),SIGKILL)==0);
            }
            p.value=block(p.value);
            send_packet(s[1],p);
        }
    }
    close(s[1]);
    return (Peer){pid,s[0]};
}

static int accept_result(Transaction *t, Packet p) {
    if (p.epoch!=t->epoch || p.lane>=2 ||
        p.attempt!=t->version[p.lane] || (t->mask & (1u<<p.lane))) return 0;
    t->pending[p.lane]=p.value;
    t->mask|=1u<<p.lane;
    return 1;
}

typedef struct { uint64_t a,b; } Final;
static Final run(int victim) {
    Peer peers[2];
    peers[0]=spawn(0,victim,-1);
    peers[1]=spawn(1,victim,peers[0].fd);
    int owner[2]={0,1};
    unsigned completed[2]={0}, retries=0;
    uint64_t state[2]={17,91}, counter=0;
    Packet previous={0};
    for (unsigned e=1;e<=ROUNDS;e++) {
        Transaction tx={.epoch=e};
        Packet work[2];
        CHECK(!accept_result(&tx,previous));
        // Both lanes start from the same committed snapshot.
        for (int i=0;i<2;i++) {
            work[i]=(Packet){e,i,0,state[i]};
            send_packet(peers[owner[i]].fd,work[i]);
        }
        while (tx.mask!=3) {
            struct pollfd watch[2];
            for (int i=0;i<2;i++)
                watch[i]=(struct pollfd){peers[i].fd,POLLIN,0};
            CHECK(poll(watch,2,2000)>0);
            for (int src=0;src<2;src++) {
                if (!watch[src].revents) continue;
                Packet result;
                ssize_t n=recv(peers[src].fd,&result,sizeof result,0);
                if (n==0) {
                    // EOF is the only failure signal the scheduler uses.
                    close(peers[src].fd);
                    peers[src].fd=-1;
                    CHECK(peers[1-src].fd>=0);
                    for (int lane=0;lane<2;lane++) {
                        if (owner[lane]!=src) continue;
                        owner[lane]=1-src;
                        if (tx.mask & (1u<<lane)) continue;
                        tx.version[lane]++;
                        CHECK(!accept_result(&tx,work[lane]));
                        work[lane].attempt++;
                        send_packet(peers[1-src].fd,work[lane]);
                        retries++;
                    }
                    continue;
                }
                CHECK(n==sizeof result);
                CHECK(result.lane<2 && owner[result.lane]==src);
                CHECK(accept_result(&tx,result));
                CHECK(!accept_result(&tx,result));
                CHECK(counter==e-1);
                completed[src]++;
                previous=result;
            }
        }
        CHECK(tx.mask==3);
        for (int i=0;i<2;i++) CHECK(tx.pending[i]==reference(state[i]));
        // Cross-lane dependency forces both outputs into the next epoch.
        state[0]=tx.pending[0]+tx.pending[1];
        state[1]=tx.pending[1]^tx.pending[0];
        ++counter;
    }
    for (int i=0;i<2;i++) {
        CHECK(completed[i]==(victim<0?ROUNDS:(victim==i?8:2*ROUNDS-8)));
        if (peers[i].fd>=0) close(peers[i].fd);
        int status;
        CHECK(waitpid(peers[i].pid,&status,0)==peers[i].pid);
        if (i==victim) CHECK(WIFSIGNALED(status) && WTERMSIG(status)==SIGKILL);
        else CHECK(WIFEXITED(status) && WEXITSTATUS(status)==0);
    }
    CHECK(counter==ROUNDS && retries==(unsigned)(victim>=0));
    printf("victim=%d commits=%" PRIu64 " lanes=%u/%u retries=%u state=%016" PRIx64 "/%016" PRIx64 "\n",
           victim,counter,completed[0],completed[1],retries,state[0],state[1]);
    return (Final){state[0],state[1]};
}

int main(void) {
    alarm(20);
    Final control=run(-1);
    for (int i=0;i<2;i++) {
        Final recovered=run(i);
        CHECK(recovered.a==control.a && recovered.b==control.b);
    }
    puts("GENESIS_CPU_REPLAY_PASSED");
}
