// Force actual anonymous memory pressure without requesting explicit pageout.
// Keep the full allocation live until every page has been written.
#include <sys/sysinfo.h>
#define CAP_MIB 272U
#define CAP_PAGES (CAP_MIB*256U)
static uint64_t next_word(uint64_t x){
    x^=x<<13;x^=x>>7;x^=x<<17;return x;
}
static void test_capacity(void){
    struct sysinfo info;
    if(sysinfo(&info))fail("sysinfo");
    uint64_t ram=(uint64_t)info.totalram*info.mem_unit;
    uint64_t total=(uint64_t)info.totalswap*info.mem_unit;
    uint64_t baseline=(uint64_t)(info.totalswap-info.freeswap)*info.mem_unit;
    size_t len=(size_t)CAP_PAGES*BLOCK;
    if(!ram||ram>256ULL*1024*1024||ram>=len||!total)fail("capacity-geometry");
    void *area=mmap(NULL,len,PROT_READ|PROT_WRITE,MAP_PRIVATE|MAP_ANONYMOUS,-1,0);
    if(area==MAP_FAILED)fail("capacity-map");
    volatile uint64_t *words=area;
    struct timespec t;
    if(clock_gettime(CLOCK_MONOTONIC,&t))fail("capacity-clock");
    uint64_t seed=((uint64_t)t.tv_nsec<<32)|1;
    printf("GENESIS_PRESSURE_BEGIN usable=%llu swap=%llu\n",(unsigned long long)ram,(unsigned long long)total);
    for(unsigned n=0;n<CAP_PAGES;n++){
        uint64_t x=seed^((uint64_t)n<<1);
        for(unsigned i=0;i<BLOCK/8;i++){
            x=next_word(x);words[n*(BLOCK/8)+i]=x;
        }
    }
    if(sysinfo(&info))fail("pressure-stats");
    uint64_t used=(uint64_t)(info.totalswap-info.freeswap)*info.mem_unit;
    if(used<baseline+16ULL*1024*1024)fail("capacity-swap-usage");
    printf("GENESIS_PRESSURE_FULL pages=%u swapDelta=%llu\n",CAP_PAGES,(unsigned long long)(used-baseline));
    struct rusage before,after;
    if(getrusage(RUSAGE_SELF,&before))fail("capacity-rusage");
    // Verify recent pages first. Release only fully checked 1 MiB chunks
    // so reads of older pages do not force a second full working-set scan.
    for(unsigned chunk=CAP_MIB;chunk>0;chunk--){
        unsigned start=(chunk-1)*256;
        for(unsigned n=start;n<start+256;n++){
            uint64_t x=seed^((uint64_t)n<<1);
            for(unsigned i=0;i<BLOCK/8;i++){
                x=next_word(x);
                if(words[n*(BLOCK/8)+i]!=x)fail("capacity-word-mismatch");
            }
        }
        if(madvise((unsigned char*)area+start*BLOCK,256*BLOCK,MADV_DONTNEED))fail("release-checked");
    }
    if(getrusage(RUSAGE_SELF,&after)||after.ru_majflt<=before.ru_majflt)fail("capacity-faults");
    if(munmap(area,len))fail("capacity-unmap");
    printf("GENESIS_PRESSURE_VERIFIED bytes=%zu faults=%ld\n",len,after.ru_majflt-before.ru_majflt);
}
