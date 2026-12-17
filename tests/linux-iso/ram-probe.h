// Cooperative guest lab. The control page stays resident during both cycles.
#include <sys/mman.h>
#include <time.h>
#define RAM_PAGES 8
static volatile uint32_t *arena;
static uint64_t digests[RAM_PAGES];
static unsigned ram_phase;
static uint64_t page_hash(volatile uint32_t *p){
    uint64_t h=14695981039346656037ULL;
    for(unsigned i=0;i<BLOCK/4;i++)h=(h^p[i])*1099511628211ULL;
    return h;
}
static void fill_pages(unsigned round){
    struct timespec t;
    if(clock_gettime(CLOCK_MONOTONIC,&t))fail("clock");
    uint32_t seed=(uint32_t)t.tv_nsec|1;
    for(unsigned n=0;n<=RAM_PAGES;n++){
        volatile uint32_t *p=arena+n*(BLOCK/4);
        if(round==2&&n==RAM_PAGES)break;
        for(unsigned i=0;i<BLOCK/4;i++){
            seed^=seed<<13;seed^=seed>>17;seed^=seed<<5;
            p[i]=seed;
        }
        p[0]=0x47525047U;p[1]=round==1?0x51bca326U:0x51bca327U;p[2]=n;p[3]=round;
        p[BLOCK/4-1]=0x92cd33e1U^n;
        if(n<RAM_PAGES)digests[n]=page_hash(p);
        else p[4]=0;
    }
}
static void init_ram(void){
    size_t size=(RAM_PAGES+1)*BLOCK;
    void *mem=mmap(NULL,size,PROT_READ|PROT_WRITE,MAP_PRIVATE|MAP_ANONYMOUS,-1,0);
    if(mem==MAP_FAILED||mlock(mem,size))fail("pin-ram");
    arena=mem;fill_pages(1);
}
// mlock keeps these pages resident but does not guarantee stable physical
// addresses. Publish the discovery signature only on the current mappings
// after pressure, so stale copies cannot be mistaken for live pages.
static void publish_ram(void){
    for(unsigned n=0;n<=RAM_PAGES;n++){
        volatile uint32_t *p=arena+n*(BLOCK/4);
        if(n<RAM_PAGES&&page_hash(p)!=digests[n])fail("ram-pressure-mismatch");
        if(p[1]!=0x51bca326U||p[2]!=n||p[3]!=1)fail("ram-pressure-tag");
        if(n==RAM_PAGES&&p[4]!=0)fail("ram-pressure-command");
        p[1]=0x51bca327U;
        if(n<RAM_PAGES)digests[n]=page_hash(p);
    }
    puts("GENESIS_PINNED_PRESSURE_VERIFIED pages=8");
    puts("GENESIS_RAM_READY pages=8");
}
static void poll_ram(void){
    volatile uint32_t *cmd=arena+RAM_PAGES*(BLOCK/4)+4;
    unsigned request=__atomic_load_n(cmd,__ATOMIC_ACQUIRE);
    if(request==ram_phase)return;
    if(request!=ram_phase+1||request>4)fail("ram-order");
    if(request&1){
        for(unsigned i=0;i<RAM_PAGES*(BLOCK/4);i++)if(arena[i])fail("ram-not-empty");
        printf("GENESIS_RAM_EMPTY round=%u\n",(request+1)/2);
    }else{
        for(unsigned i=0;i<RAM_PAGES;i++)
            if(page_hash(arena+i*(BLOCK/4))!=digests[i])fail("ram-mismatch");
        if(request==2)fill_pages(2);
        printf("GENESIS_RAM_RESTORED round=%u\n",request/2);
    }
    ram_phase=request;
}
