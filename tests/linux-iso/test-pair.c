// Test the guest applications against each other on host loopback only.
#define GENESIS_PAIR_LOCAL_TEST
#define main guest_init
#include "writable-probe.c"
#undef main
#include <assert.h>
#include <signal.h>
#include <sys/wait.h>
int main(void){
    volatile uint32_t *m=mmap(NULL,8192,PROT_READ|PROT_WRITE,MAP_SHARED|MAP_ANONYMOUS,-1,0);
    assert(m!=MAP_FAILED);
    pid_t children[2];
    for(int i=0;i<2;i++){
        children[i]=fork();assert(children[i]>=0);
        if(!children[i]){
            pair_control=m+1024*i;
            server_role=!i;
            alarm(10);
            pair_app(NULL);
            _exit(1);
        }
    }
    alarm(10);
    while(!m[401]||!m[1425])usleep(1000);
    for(unsigned n=1;n<=2;n++){
        char nonce[33];
        snprintf(nonce,sizeof nonce,"%032x",n);
        memcpy((void*)(m+1024+910),nonce,32);
        __atomic_store_n(m+1024+405,n,__ATOMIC_RELEASE);
        while(m[404]!=n||m[1428]!=n)usleep(1000);
        const char *html=(const char*)(m+928);
        assert(strstr(html,nonce)&&!strcmp(html,(const char*)(m+1024+928)));
        puts(html);
    }
    for(int i=0;i<2;i++){kill(children[i],SIGTERM);waitpid(children[i],NULL,0);}
}
