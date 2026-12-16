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
int main(void){
    setvbuf(stdout,NULL,_IONBF,0);
    struct utsname u;
    if(uname(&u)||strcmp(u.machine,"x86_64")||getpid()!=1)fail("architecture-or-pid");
    printf("GENESIS_LINUX_USERSPACE_OK arch=%s pid=1 kernel=%s\n",u.machine,u.release);
    if(mount("devtmpfs","/dev","devtmpfs",0,NULL)&&errno!=EBUSY)fail("devtmpfs");
    int fd=-1;
    for(int tries=0;tries<30&&fd<0;tries++){fd=open("/dev/sda",O_RDWR|O_DIRECT|O_CLOEXEC);if(fd<0)sleep(1);}
    if(fd<0)fail("open-sda");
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
        printf("GENESIS_LINUX_HEARTBEAT sequence=%u\n",sequence);
        sleep(1);
    }
}
