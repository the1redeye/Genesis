/* Native unit test of actual driver source; QEMU and Emscripten API stubs.
 * No native QEMU link or WASM compilation is implied.
 */
#include <assert.h>
#include <ctype.h>
#include <errno.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef struct {const char *filename;} QDict;
typedef struct {int set;} Error;
typedef struct {void *opaque;} BlockDriverState;
typedef struct {uint8_t *data;size_t size;} QEMUIOVector;
typedef unsigned BdrvRequestFlags;
typedef uint64_t guint64;
#define coroutine_fn
#define g_str_has_prefix(s,p) (strncmp((s),(p),strlen(p))==0)
#define g_ascii_isdigit isdigit
#define g_ascii_strtoull strtoull
#define g_malloc malloc
static void cleanup_free(void *p){free(*(void**)p);}
#define g_autofree __attribute__((cleanup(cleanup_free)))
#define MIN(a,b) ((a)<(b)?(a):(b))
#define BDRV_O_RDWR 2
static void error_setg(Error **e,const char *format,...){(void)format;static Error err={1};if(e)*e=&err;}
static const char *qdict_get_try_str(QDict *d,const char *k){return strcmp(k,"filename")?NULL:d->filename;}
static void qdict_del(QDict *d,const char *k){if(!strcmp(k,"filename"))d->filename=NULL;}
static size_t qemu_iovec_from_buf(QEMUIOVector *q,size_t off,const void *buf,size_t count){
    if(off>q->size)return 0;
    size_t n=MIN(q->size-off,count);memcpy(q->data+off,buf,n);return n;
}
typedef struct {
    const char *format_name,*protocol_name;
    bool bdrv_needs_filename;
    size_t instance_size;
    int (*bdrv_file_open)(BlockDriverState*,QDict*,int,Error**);
    void (*bdrv_parse_filename)(const char*,QDict*,Error**);
    int64_t (*bdrv_co_getlength)(BlockDriverState*);
    int (*bdrv_co_preadv)(BlockDriverState*,int64_t,int64_t,QEMUIOVector*,BdrvRequestFlags);
} BlockDriver;
static BlockDriver *registered;
static void bdrv_register(BlockDriver *d){registered=d;}
#define block_init(f)
#define EM_JS(ret,name,args,...) static ret name args;
#include "../overlay/genesis-iso.c"
static int calls,error_code,largest;
static int genesis_iso_read_js(const char *token,int offset,int count,uint8_t *dest,int timeout_ms){
    assert(strlen(token)==32);assert(timeout_ms==30000);
    calls++;if(count>largest)largest=count;
    if(error_code)return error_code;
    for(int i=0;i<count;i++)dest[i]=(uint8_t)(offset+i);
    return 0;
}
static int checks;
#define CHECK(test,name) do{if(!(test)){fprintf(stderr,"FAIL: %s\n",name);return 1;}checks++;printf("PASS: %s\n",name);}while(0)
static const char *ok="genesis-iso://0123456789abcdef0123456789abcdef/4194304";
static int open_with(BlockDriverState *bs,const char *uri,int flags){QDict d={uri};Error *err=NULL;return genesis_open(bs,&d,flags,&err);}
int main(void){
    GenesisISOState s={0};BlockDriverState bs={&s};
    genesis_iso_init();
    CHECK(registered&&registered->bdrv_needs_filename&&!strcmp(registered->protocol_name,"genesis-iso"),"registered read-only protocol retains filename");
    CHECK(open_with(&bs,ok,0)==0&&genesis_getlength(&bs)==4194304&&!strcmp(s.token,"0123456789abcdef0123456789abcdef"),"parse correct token and image geometry");
    CHECK(open_with(&bs,ok,BDRV_O_RDWR)==-EROFS,"reject writable open");
    CHECK(open_with(&bs,"genesis-iso://X123456789abcdef0123456789abcdef/4194304",0)==-EINVAL,"reject invalid token");
    CHECK(open_with(&bs,"genesis-iso://0123456789abcdef0123456789abcdef/513",0)==-EINVAL,"reject non-sector-aligned size");
    CHECK(open_with(&bs,"genesis-iso://0123456789abcdef0123456789abcdef/67109376",0)==-EINVAL,"reject oversized media");
    CHECK(open_with(&bs,ok,0)==0,"restore valid session");
    size_t size=2*1024*1024+512;uint8_t *buf=malloc(size);assert(buf);
    QEMUIOVector q={buf,size};
    CHECK(genesis_pread(&bs,13,size,&q,0)==0&&calls==3&&largest==1024*1024,"C callback splits reads into bounded chunks");
    bool exact=true;for(size_t i=0;i<size;i++)if(buf[i]!=(uint8_t)(i+13)){exact=false;break;}
    CHECK(exact,"copy exact bytes across chunks");
    CHECK(genesis_pread(&bs,s.size-1,2,&q,0)==-EINVAL,"reject out-of-range C read");
    CHECK(genesis_pread(&bs,-1,1,&q,0)==-EINVAL,"reject negative C read");
    error_code=-ETIMEDOUT;
    CHECK(genesis_pread(&bs,0,512,&q,0)==-ETIMEDOUT,"preserve timeout failure");
    error_code=-5;
    CHECK(genesis_pread(&bs,0,512,&q,0)==-EIO,"propagate failed provider read");
    error_code=0;q.size=1;
    CHECK(genesis_pread(&bs,0,512,&q,0)==-EIO,"reject short vector copy");
    free(buf);printf("%d checks passed (native mock API harness)\n",checks);return 0;
}
