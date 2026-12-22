// The actual Linux PID 1 writes two blocks on a 1 MiB raw test disk. O_DIRECT
// prevents a guest page-cache hit from masquerading as a surviving peer read.
// An isolated gate block is written by the acceptance harness only after repair.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/fs.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/sysmacros.h>
#include <sys/utsname.h>
#include <unistd.h>
#define BLOCK 4096
#define DISK_SIZE (1024*1024)
#define FIRST_OFFSET 65536
#define SECOND_OFFSET 131072
#define GATE_OFFSET 196608
static void fail(const char *why){
    fprintf(stderr,"GENESIS_LINUX_PROBE_FAILED disk=%s errno=%d\n",why,errno);
    fflush(stderr);
    for(;;)sleep(30);
}
static void pattern(unsigned char *buf,unsigned mult,unsigned add){
    for(size_t i=0;i<BLOCK;i++)buf[i]=(unsigned char)(i*mult+add);
}
static void get_block(int fd,void *buf,off_t off){
    if(pread(fd,buf,BLOCK,off)!=BLOCK)fail("direct-read");
}
static void put_block(int fd,void *buf,off_t off){
    if(pwrite(fd,buf,BLOCK,off)!=BLOCK)fail("direct-write");
    if(fsync(fd))fail("fsync");
}
// Tiny Core creates device nodes in its ordinary userspace boot sequence.
// This custom PID 1 bypasses that sequence; the pinned kernel does not have
// devtmpfs (native control observed ENODEV). Query the registered disk's
// sysfs device number instead of assuming a device node already exists.
static int open_test_disk(void){
    if(mkdir("/sys",0755)&&errno!=EEXIST)fail("sysfs-directory");
    if(mount("sysfs","/sys","sysfs",MS_NOSUID|MS_NODEV|MS_NOEXEC,NULL)&&errno!=EBUSY)
        fail("sysfs-mount");
    const char *node="/genesis-scratch-disk";
    unsigned maj=0,min=0;
    FILE *device=NULL;
    for(int tries=0;tries<30&&!device;tries++){
        device=fopen("/sys/class/block/sda/dev","r");
        if(!device)sleep(1);
    }
    if(!device)fail("disk-sysfs");
    if(fscanf(device,"%u:%u",&maj,&min)!=2){fclose(device);fail("disk-device-number");}
    fclose(device);
    dev_t number=makedev(maj,min);
    if(!maj||major(number)!=maj||minor(number)!=min)fail("invalid-device-number");
    if(mknod(node,S_IFBLK|0600,number)&&errno!=EEXIST)fail("disk-mknod");
    struct stat st;
    if(lstat(node,&st)||!S_ISBLK(st.st_mode)||st.st_rdev!=number)fail("disk-node-identity");
    int fd=open(node,O_RDWR|O_DIRECT|O_CLOEXEC);
    if(fd<0)fail("open-test-disk");
    printf("GENESIS_DISK_DEVICE_OK major=%u minor=%u\n",maj,min);
    return fd;
}
#include "ram-probe.h"
#include "swap-probe.h"
#include "capacity.h"
#include "guest-http.h"
#include "guest-net.h"
#include "guest-pair.h"
int main(void){
    setvbuf(stdout,NULL,_IONBF,0);
    struct utsname u;
    if(uname(&u)||strcmp(u.machine,"x86_64")||getpid()!=1)fail("architecture-or-pid");
    printf("GENESIS_LINUX_USERSPACE_OK arch=%s pid=1 kernel=%s\n",u.machine,u.release);
    int fd=open_test_disk();
    uint64_t size=0;
    if(ioctl(fd,BLKGETSIZE64,&size)||size!=DISK_SIZE)fail("unexpected-disk-geometry");
    unsigned char *first=NULL,*second=NULL,*gate=NULL,*readback=NULL;
    if(posix_memalign((void **)&first,BLOCK,BLOCK)||posix_memalign((void **)&second,BLOCK,BLOCK)||
       posix_memalign((void **)&gate,BLOCK,BLOCK)||posix_memalign((void **)&readback,BLOCK,BLOCK))fail("alignment");
    pattern(first,31,73);pattern(second,17,91);pattern(gate,7,33);
    memset(readback,0xff,BLOCK);get_block(fd,readback,SECOND_OFFSET);
    for(size_t i=0;i<BLOCK;i++)if(readback[i]!=0)fail("second-block-not-initially-zero");
    put_block(fd,first,FIRST_OFFSET);get_block(fd,readback,FIRST_OFFSET);
    if(memcmp(first,readback,BLOCK))fail("first-readback");
    puts("GENESIS_DISK_FIRST_WRITE_OK");
    init_ram();
    test_swap();
    test_capacity();
    init_http(u.release,fd);
    init_net();
    init_pair();
    publish_ram();
    unsigned sequence=0;int second_written=0;
    for(;;){
        get_block(fd,readback,FIRST_OFFSET);
        if(memcmp(first,readback,BLOCK))fail("first-data-corrupted");
        printf("GENESIS_DISK_FIRST_READ_OK sequence=%u\n",++sequence);
        get_block(fd,readback,GATE_OFFSET);
        if(!second_written&&!memcmp(readback,gate,BLOCK)){
            put_block(fd,second,SECOND_OFFSET);get_block(fd,readback,SECOND_OFFSET);
            if(memcmp(second,readback,BLOCK))fail("second-readback");
            second_written=1;puts("GENESIS_DISK_SECOND_WRITE_OK");
        }
        if(second_written){get_block(fd,readback,SECOND_OFFSET);if(memcmp(second,readback,BLOCK))fail("second-data-corrupted");}
        poll_ram();
        poll_http();
        printf("\nGENESIS_LINUX_HEARTBEAT sequence=%u\n",sequence);
        if(ram_phase==4){for(int tick=0;tick<20;tick++){poll_net();poll_pair();usleep(50000);}}
        else sleep(1);
    }
}
