// Dedicated disposable second IDE device. Linux owns swap slot assignment
// and faults anonymous pages back in on ordinary memory loads.
#include <sys/swap.h>
#include <sys/resource.h>
#define SWAP_SIZE (192U*1024*1024)
#define WORK_PAGES 8
static void check_workload(volatile uint32_t *p,const uint64_t *expected){
    for(unsigned i=0;i<WORK_PAGES;i++)
        if(page_hash(p+i*(BLOCK/4))!=expected[i])fail("anonymous-page-mismatch");
}
static void test_swap(void){
    const char *path="/genesis-volatile-swap";
    unsigned maj=0,min=0;
    FILE *f=NULL;
    for(int i=0;i<30&&!f;i++){
        f=fopen("/sys/class/block/sdb/dev","r");
        if(!f)sleep(1);
    }
    if(!f||fscanf(f,"%u:%u",&maj,&min)!=2||!maj)fail("swap-sysfs");
    fclose(f);
    dev_t number=makedev(maj,min);
    if(mknod(path,S_IFBLK|0600,number))fail("swap-node");
    int fd=open(path,O_RDWR|O_CLOEXEC|O_NOFOLLOW);
    struct stat st;
    uint64_t size=0;
    if(fd<0||fstat(fd,&st)||!S_ISBLK(st.st_mode)||st.st_rdev!=number||
       ioctl(fd,BLKGETSIZE64,&size)||size!=SWAP_SIZE)fail("swap-identity");
    unsigned char header[BLOCK]={0};
    if(pread(fd,header,BLOCK,0)!=BLOCK)fail("swap-read");
    for(unsigned i=0;i<BLOCK;i++)if(header[i])fail("swap-not-blank");
    uint32_t v=1,last=SWAP_SIZE/BLOCK-1;
    memcpy(header+1024,&v,4);memcpy(header+1028,&last,4);
    memcpy(header+BLOCK-10,"SWAPSPACE2",10);
    put_block(fd,header,0);close(fd);
    if(swapon(path,0))fail("swapon");
    puts("GENESIS_SWAP_ACTIVE");
    size_t len=WORK_PAGES*BLOCK;
    void *area=mmap(NULL,len,PROT_READ|PROT_WRITE,MAP_PRIVATE|MAP_ANONYMOUS,-1,0);
    if(area==MAP_FAILED)fail("anonymous-map");
    volatile uint32_t *p=area;
    uint64_t expected[WORK_PAGES];
    struct timespec ts;
    if(clock_gettime(CLOCK_MONOTONIC,&ts))fail("swap-clock");
    uint32_t seed=(uint32_t)ts.tv_nsec|1;
    for(unsigned i=0;i<len/4;i++){
        seed^=seed<<13;seed^=seed>>17;seed^=seed<<5;
        p[i]=seed;
    }
    for(unsigned i=0;i<WORK_PAGES;i++)expected[i]=page_hash(p+i*(BLOCK/4));
    unsigned char resident[WORK_PAGES];
    unsigned remaining=WORK_PAGES;
    for(int tries=0;tries<30&&remaining;tries++){
        if(madvise(area,len,MADV_PAGEOUT))fail("pageout");
        usleep(200000);
        if(mincore(area,len,resident))fail("mincore");
        remaining=0;
        // The first pass may leave clean pages in the swap cache with
        // no present PTE. Remap only those still resident so a second
        // reclaim pass can discard them without reading evicted pages.
        for(unsigned i=0;i<WORK_PAGES;i++)if(resident[i]&1){
            remaining++;
            (void)p[i*(BLOCK/4)];
        }
        printf("GENESIS_RECLAIM pass=%d resident=%u\n",tries+1,remaining);
    }
    if(remaining)fail("pages-still-resident");
    puts("GENESIS_SWAP_NONRESIDENT pages=8");
    struct rusage before,after;
    if(getrusage(RUSAGE_SELF,&before))fail("usage-before");
    check_workload(p,expected);
    if(getrusage(RUSAGE_SELF,&after)||after.ru_majflt<=before.ru_majflt)fail("missing-major-fault");
    printf("GENESIS_SWAP_RECOVERED pages=8 faults=%ld\n",after.ru_majflt-before.ru_majflt);
    munmap(area,len);
}
