// Second point-to-point route. The guest kernel owns both TCP endpoints.
// The owner only transports bounded IPv4 packets between TUN and WebRTC.
#include <pthread.h>
#ifndef GENESIS_PAIR_LOCAL_TEST
#define SERVER_IP 0x0a4e0001U
#define CLIENT_IP 0x0a4e0002U
#else
#define SERVER_IP 0x7f000001U
#define CLIENT_IP 0x7f000001U
#endif
#define PAIR_PORT 8082
#define PAIR_MTU 576
static int pair_fd=-1,server_role;
static volatile uint32_t *pair_control;
static uint32_t load_pair(int word){return __atomic_load_n(pair_control+word,__ATOMIC_ACQUIRE);}
static void store_pair(int word,uint32_t x){__atomic_store_n(pair_control+word,x,__ATOMIC_RELEASE);}
static void pair_address(unsigned long op,uint32_t ip){
    struct ifreq ifr={.ifr_name="gen1"};
    struct sockaddr_in a={.sin_family=AF_INET,.sin_addr.s_addr=htonl(ip)};
    memcpy(&ifr.ifr_addr,&a,sizeof a);
    if(ioctl(udp_fd,op,&ifr))fail("gen1-address");
}
static int page_body(char *body,size_t size,const char *nonce,unsigned count,const char *tag){
    return snprintf(body,size,"<!doctype html><title>Genesis</title><h1>Linux at 10.78.0.1</h1>"
        "<p>%s</p><p>%u</p><p>%s</p>",nonce,count,tag);
}
static void pair_result(const char *body,unsigned count){
    size_t n=strlen(body);
    if(n>300)fail("pair-result-size");
    memcpy((void*)(pair_control+928),body,n+1);
    store_pair(404,count);
}
static void *pair_app(void *unused){
    (void)unused;
    struct sockaddr_in addr={.sin_family=AF_INET,.sin_port=htons(PAIR_PORT),
        .sin_addr.s_addr=htonl(SERVER_IP)};
    int listener=-1;
    char tag[17]={0};
    if(server_role){
        struct timespec ts;
        if(clock_gettime(CLOCK_MONOTONIC,&ts))fail("pair-clock");
        snprintf(tag,sizeof tag,"%016llx",(unsigned long long)ts.tv_sec*1000000000ULL+(unsigned long long)ts.tv_nsec);
        listener=socket(AF_INET,SOCK_STREAM,0);
        if(listener<0||bind(listener,(const struct sockaddr*)&addr,sizeof addr)||listen(listener,2))fail("pair-listen");
    }
    store_pair(401,1);
    for(unsigned count=1;;count++){
        char nonce[33]={0},wire[1024],body[301],request[160];
        if(server_role){
            struct sockaddr_in remote={0};socklen_t size=sizeof remote;
            int fd=accept(listener,(struct sockaddr*)&remote,&size);
            if(fd<0||remote.sin_addr.s_addr!=htonl(CLIENT_IP))fail("pair-source");
            int n=read_deadline(fd,wire,sizeof wire,15);
            if(n<1||sscanf(wire,"GET /%32[0-9a-f]",nonce)!=1||strlen(nonce)!=32)fail("pair-get");
            int expected=snprintf(request,sizeof request,"GET /%s HTTP/1.1\r\nHost: 10.78.0.1:8082\r\nConnection: close\r\n\r\n",nonce);
            if(n!=expected||memcmp(request,wire,(size_t)n))fail("pair-request");
            int length=page_body(body,sizeof body,nonce,count,tag);
            n=snprintf(wire,sizeof wire,"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s",length,body);
            if(n<1||(size_t)n>=sizeof wire||send_all(fd,wire,(size_t)n))fail("pair-response");
            close(fd);pair_result(body,count);
        }else{
            while(load_pair(405)!=count)usleep(20000);
            memcpy(nonce,(const void*)(pair_control+910),32);
            if(strspn(nonce,"0123456789abcdef")!=32)fail("pair-nonce");
            int fd=socket(AF_INET,SOCK_STREAM,0);
            if(fd<0||connect(fd,(const struct sockaddr*)&addr,sizeof addr))fail("pair-connect");
            struct sockaddr_in local={0};socklen_t size=sizeof local;
            if(getsockname(fd,(struct sockaddr*)&local,&size)||local.sin_addr.s_addr!=htonl(CLIENT_IP))fail("pair-client-address");
            int n=snprintf(request,sizeof request,"GET /%s HTTP/1.1\r\nHost: 10.78.0.1:8082\r\nConnection: close\r\n\r\n",nonce);
            if(send_all(fd,request,(size_t)n)||shutdown(fd,SHUT_WR))fail("pair-send");
            n=read_deadline(fd,wire,sizeof wire,15);close(fd);
            int length=0,offset=0;
            if(n<1||sscanf(wire,"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%n",&length,&offset)!=1||
               offset<=0||length<=0||length>300||n!=length+offset||!strstr(wire+offset,nonce))fail("pair-receive");
            pair_result(wire+offset,count);
        }
    }
    return NULL;
}
static void init_pair(void){
    pair_control=arena+RAM_PAGES*(BLOCK/4);
    for(int i=400;i<=405;i++)store_pair(i,0);
}
static void poll_pair(void){
    if(pair_fd<0){
        unsigned role=load_pair(400);
        if(!role)return;
        if(role>2)fail("pair-role");
        server_role=role==1;
        pair_fd=open("/genesis-tun",O_RDWR|O_NONBLOCK|O_CLOEXEC);
        struct ifreq ifr={.ifr_name="gen1",.ifr_flags=IFF_TUN|IFF_NO_PI};
        if(pair_fd<0||ioctl(pair_fd,TUNSETIFF,&ifr))fail("pair-tun");
        ifr.ifr_mtu=PAIR_MTU;
        if(ioctl(udp_fd,SIOCSIFMTU,&ifr))fail("pair-mtu");
        pair_address(SIOCSIFADDR,server_role?SERVER_IP:CLIENT_IP);
        pair_address(SIOCSIFDSTADDR,server_role?CLIENT_IP:SERVER_IP);
        pair_address(SIOCSIFNETMASK,0xffffffffU);
        if(ioctl(udp_fd,SIOCGIFFLAGS,&ifr))fail("pair-flags");
        ifr.ifr_flags|=IFF_UP;
        if(ioctl(udp_fd,SIOCSIFFLAGS,&ifr))fail("pair-up");
        pthread_t thread;
        if(pthread_create(&thread,NULL,pair_app,NULL))fail("pair-thread");
    }
    unsigned n=load_pair(402);
    if(n){
        if(n<40||n>PAIR_MTU||write(pair_fd,(const void*)(pair_control+416),n)!=(ssize_t)n)fail("pair-in");
        store_pair(402,0);
    }
    if(!load_pair(403)){
        unsigned char out[PAIR_MTU+1];
        ssize_t len=read(pair_fd,out,sizeof out);
        if(len<0&&errno!=EAGAIN&&errno!=EINTR)fail("pair-out");
        if(len>0&&out[0]==0x45&&out[9]==6){
            if(len>PAIR_MTU)fail("pair-oversize");
            memcpy((void*)(pair_control+672),out,(size_t)len);
            store_pair(403,(unsigned)len);
        }
    }
}
