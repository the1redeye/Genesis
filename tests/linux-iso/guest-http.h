// A separate guest process serves one bounded HTTP endpoint on Linux lo.
// Only a fixed-size hex challenge crosses the host-to-guest boundary.
#include <arpa/inet.h>
#include <net/if.h>
#include <sys/socket.h>
#include <sys/time.h>
#define HTTP_PORT 8080
#define HTTP_LIMIT 1024
static const struct sockaddr_in web_addr={
    .sin_family=AF_INET,.sin_port=__builtin_bswap16(HTTP_PORT),
    .sin_addr={.s_addr=__builtin_bswap32(INADDR_LOOPBACK)}
};
static void loopback_up(int fd){
    struct ifreq iface={.ifr_name="lo"};
    struct sockaddr_in addr=web_addr;
    addr.sin_port=0;
    memcpy(&iface.ifr_addr,&addr,sizeof(addr));
    if(ioctl(fd,SIOCSIFADDR,&iface))fail("lo-address");
    if(ioctl(fd,SIOCGIFFLAGS,&iface))fail("lo-flags");
    iface.ifr_flags|=IFF_UP;
    if(ioctl(fd,SIOCSIFFLAGS,&iface))fail("lo-up");
}
static int send_all(int fd,const char *p,size_t len){
    while(len){
        ssize_t n=send(fd,p,len,MSG_NOSIGNAL);
        if(n<=0)return -1;
        len-=(size_t)n;p+=n;
    }
    return 0;
}
static int read_deadline(int fd,char *out,size_t size,int seconds){
    struct timeval timeout={.tv_sec=seconds};
    if(setsockopt(fd,SOL_SOCKET,SO_RCVTIMEO,&timeout,sizeof timeout))return -1;
    size_t used=0;
    while(used<size-1){
        ssize_t n=recv(fd,out+used,size-1-used,0);
        if(n<0)return -1;
        if(n==0){out[used]=0;return (int)used;}
        used+=(size_t)n;
    }
    return -1;
}
static int read_all(int fd,char *out,size_t size){return read_deadline(fd,out,size,4);}
static int format_get(char *dst,size_t size,const char *challenge){
    return snprintf(dst,size,"GET /health/%s HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",challenge);
}
static void web_server(int listener,const char *kernel){
    unsigned served=0;
    for(;;){
        int fd=accept(listener,NULL,NULL);
        if(fd<0){if(errno==EINTR)continue;_exit(2);}
        char buf[HTTP_LIMIT],challenge[33]={0},exact[256];
        int n=read_all(fd,buf,sizeof buf);
        if(n>0&&sscanf(buf,"GET /health/%32[0-9a-f]",challenge)==1&&strlen(challenge)==32&&
           format_get(exact,sizeof exact,challenge)==n&&!memcmp(buf,exact,(size_t)n)){
            char body[512];
            int len=snprintf(body,sizeof body,"{\"service\":\"genesis-linux\",\"challenge\":\"%s\","
                "\"kernel\":\"%s\",\"pid\":%d,\"requests\":%u,\"port\":%d}",
                challenge,kernel,(int)getpid(),++served,HTTP_PORT);
            if(len<1||(size_t)len>=sizeof body)_exit(3);
            int total=snprintf(buf,sizeof buf,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                "Content-Length: %d\r\nConnection: close\r\n\r\n%s",len,body);
            if(total>0&&(size_t)total<sizeof buf)(void)send_all(fd,buf,(size_t)total);
        }
        close(fd);
    }
}
static int guest_get(const char *challenge,char *response){
    int fd=socket(AF_INET,SOCK_STREAM,0),len=-1;
    if(fd<0)return -1;
    char request[256];
    int n=format_get(request,sizeof request,challenge);
    if(n>0&&(size_t)n<sizeof request&&!connect(fd,(const struct sockaddr*)&web_addr,sizeof web_addr)&&
       !send_all(fd,request,(size_t)n)&&!shutdown(fd,SHUT_WR))
        len=read_all(fd,response,HTTP_LIMIT);
    close(fd);
    return len;
}
static void init_http(const char *kernel,int disk_fd){
    int listener=socket(AF_INET,SOCK_STREAM,0);
    if(listener<0)fail("http-socket");
    loopback_up(listener);
    if(bind(listener,(const struct sockaddr*)&web_addr,sizeof web_addr)||listen(listener,4))fail("http-listen");
    pid_t pid=fork();
    if(pid<0)fail("http-fork");
    if(pid==0){
        close(disk_fd);
        munmap((void*)arena,(RAM_PAGES+1)*BLOCK);
        web_server(listener,kernel);_exit(4);
    }
    close(listener);
    char response[HTTP_LIMIT];
    const char *probe="00000000000000000000000000000000";
    if(guest_get(probe,response)<1||strncmp(response,"HTTP/1.1 200 OK\r\n",17)||
       !strstr(response,probe)||!strstr(response,"\"requests\":1,"))fail("http-self-check");
    volatile uint32_t *control=arena+RAM_PAGES*(BLOCK/4);
    control[5]=0;control[6]=0;
    printf("GENESIS_HTTP_READY port=%d pid=%d\n",HTTP_PORT,(int)pid);
}
static void poll_http(void){
    volatile uint32_t *control=arena+RAM_PAGES*(BLOCK/4);
    if(ram_phase!=4||__atomic_load_n(&control[5],__ATOMIC_ACQUIRE)!=1)return;
    char challenge[33]={0},response[HTTP_LIMIT];
    memcpy(challenge,(const void*)(control+8),32);
    int n=strspn(challenge,"0123456789abcdef")==32?guest_get(challenge,response):-1;
    if(n>0)memcpy((void*)(control+8),response,(size_t)n);
    control[6]=n>0?(unsigned)n:0;
    __atomic_store_n(&control[5],2,__ATOMIC_RELEASE);
}
