// Private point-to-point TUN. Only the lab UDP exchange reaches this port.
#include <linux/if_tun.h>
#include <poll.h>
#define GUEST_IP 0x0a4d0001U
#define PEER_IP  0x0a4d0002U
#define FRAME 512
#define DGRAM (FRAME-28)
static int tun_fd,udp_fd;
static unsigned net_packets;
static void set_net_addr(unsigned long op,uint32_t ip){
    struct ifreq ifr={.ifr_name="gen0"};
    struct sockaddr_in a={.sin_family=AF_INET,.sin_addr.s_addr=htonl(ip)};
    memcpy(&ifr.ifr_addr,&a,sizeof a);
    if(ioctl(udp_fd,op,&ifr))fail("gen0-address");
}
static int readable(int fd){
    struct pollfd poller={.fd=fd,.events=POLLIN};
    return poll(&poller,1,1500)==1&&(poller.revents&POLLIN);
}
static int exchange_packet(unsigned char *frame){
    if(frame[0]!=0x45||frame[9]!=17||memcmp(frame+12,"\x0a\x4d\x00\x02\x0a\x4d\x00\x01",8)||
       memcmp(frame+20,"\x9c\x40\x1f\x91\x01\xec",6)||memcmp(frame+28,"GNS1",4))return -1;
    if(write(tun_fd,frame,FRAME)!=FRAME||!readable(udp_fd))return -2;
    struct sockaddr_in source={0};socklen_t len=sizeof source;
    unsigned char payload[DGRAM+1];
    ssize_t n=recvfrom(udp_fd,payload,sizeof payload,0,(struct sockaddr*)&source,&len);
    if(n!=DGRAM||source.sin_addr.s_addr!=htonl(PEER_IP)||source.sin_port!=htons(40000)||
       memcmp(payload,frame+28,DGRAM))return -3;
    payload[2]='R';
    uint32_t count=htonl(++net_packets);
    memcpy(payload+4,&count,4);
    if(sendto(udp_fd,payload,DGRAM,0,(struct sockaddr*)&source,len)!=DGRAM)return -4;
    for(int i=0;i<10&&readable(tun_fd);i++){
        unsigned char reply[1600];
        ssize_t size=read(tun_fd,reply,sizeof reply);
        if(size==FRAME&&reply[0]==0x45&&reply[9]==17&&!memcmp(reply+28,payload,DGRAM)){
            memcpy(frame,reply,FRAME);return 0;
        }
    }
    return -5;
}
static void init_net(void){
    if(mknod("/genesis-tun",S_IFCHR|0600,makedev(10,200)))fail("tun-node");
    tun_fd=open("/genesis-tun",O_RDWR|O_NONBLOCK|O_CLOEXEC);
    struct ifreq ifr={.ifr_name="gen0",.ifr_flags=IFF_TUN|IFF_NO_PI};
    if(tun_fd<0||ioctl(tun_fd,TUNSETIFF,&ifr))fail("tun-create");
    udp_fd=socket(AF_INET,SOCK_DGRAM|SOCK_CLOEXEC,0);
    if(udp_fd<0)fail("udp-socket");
    set_net_addr(SIOCSIFADDR,GUEST_IP);
    set_net_addr(SIOCSIFDSTADDR,PEER_IP);
    set_net_addr(SIOCSIFNETMASK,0xffffffffU);
    if(ioctl(udp_fd,SIOCGIFFLAGS,&ifr))fail("tun-flags");
    ifr.ifr_flags|=IFF_UP;
    if(ioctl(udp_fd,SIOCSIFFLAGS,&ifr))fail("tun-up");
    struct sockaddr_in dst={.sin_family=AF_INET,.sin_port=htons(8081),.sin_addr.s_addr=htonl(GUEST_IP)};
    if(bind(udp_fd,(struct sockaddr*)&dst,sizeof dst))fail("udp-bind");
    // Self-test the native kernel path before spending time compiling QEMU.
    unsigned char frame[FRAME]={0x45,0,2,0,0,1,0x40,0,64,17,0,0,10,77,0,2,10,77,0,1,
        0x9c,0x40,0x1f,0x91,1,0xec,0,0,'G','N','S','1'};
    unsigned sum=0;
    for(int i=0;i<20;i+=2)sum+=(frame[i]<<8)|frame[i+1];
    while(sum>>16)sum=(sum>>16)+(sum&65535);
    frame[10]=(unsigned char)(~sum>>8);frame[11]=(unsigned char)~sum;
    int rc=exchange_packet(frame);
    if(rc){errno=-rc;fail("udp-self-test");}
    volatile uint32_t *control=arena+RAM_PAGES*(BLOCK/4);
    control[270]=0;
    puts("GENESIS_TUN_READY gen0=10.77.0.1 peer=10.77.0.2 udp=8081");
}
static void poll_net(void){
    volatile uint32_t *control=arena+RAM_PAGES*(BLOCK/4);
    if(ram_phase!=4||__atomic_load_n(&control[270],__ATOMIC_ACQUIRE)!=1)return;
    unsigned char frame[FRAME];
    memcpy(frame,(const void*)(control+272),FRAME);
    int rc=exchange_packet(frame);
    if(!rc)memcpy((void*)(control+272),frame,FRAME);
    __atomic_store_n(&control[270],rc?(unsigned)(10-rc):2U,__ATOMIC_RELEASE);
}
