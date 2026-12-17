/* Native unit test of actual writable driver source; QEMU and Emscripten API stubs.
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
static size_t qemu_iovec_to_buf(QEMUIOVector *q,size_t off,void *buf,size_t count){
    if(off>q->size)return 0;
    size_t n=MIN(q->size-off,count);memcpy(buf,q->data+off,n);return n;
}
typedef struct {
    const char *format_name,*protocol_name;
    bool bdrv_needs_filename;
    size_t instance_size;
    int (*bdrv_file_open)(BlockDriverState*,QDict*,int,Error**);
    void (*bdrv_parse_filename)(const char*,QDict*,Error**);
    int64_t (*bdrv_co_getlength)(BlockDriverState*);
    int (*bdrv_co_preadv)(BlockDriverState*,int64_t,int64_t,QEMUIOVector*,BdrvRequestFlags);
    int (*bdrv_co_pwritev)(BlockDriverState*,int64_t,int64_t,QEMUIOVector*,BdrvRequestFlags);
    int (*bdrv_co_flush_to_disk)(BlockDriverState*);
} BlockDriver;
static BlockDriver *registered;
static void bdrv_register(BlockDriver *d){registered=d;}
#define block_init(f)
#define EM_JS(ret,name,args,...) static ret name args;

#include "genesis-disk.c"
static int reads,writes,flushes,error_code,largest;
static uint8_t backing[4194304];
static int genesis_disk_io_js(const char *token,int op,int offset,int count,uint8_t *data,int timeout_ms){
    assert(strlen(token)==32);assert(timeout_ms==30000);
    if(error_code)return error_code;
    if(count>largest)largest=count;
    if(op==GENESIS_DISK_FLUSH){assert(count==0&&offset==0&&!data);flushes++;return 0;}
    assert(offset>=0&&count>0&&(size_t)(offset+count)<=sizeof(backing));
    if(op==GENESIS_DISK_WRITE){memcpy(backing+offset,data,count);writes++;}
    else if(op==GENESIS_DISK_READ){memcpy(data,backing+offset,count);reads++;}
    else assert(0);
    return 0;
}
static int checks;
#define CHECK(test,name) do{if(!(test)){fprintf(stderr,"FAIL: %s\n",name);return 1;}checks++;printf("PASS: %s\n",name);}while(0)
static const char *ok="genesis-disk://0123456789abcdef0123456789abcdef/4194304";
static int open_with(BlockDriverState *bs,const char *uri,int flags){QDict d={uri};Error *err=NULL;return genesis_disk_open(bs,&d,flags,&err);}
int main(void){
    GenesisDiskState s={0};BlockDriverState bs={&s};
    genesis_disk_init();
    CHECK(registered&&!strcmp(registered->protocol_name,"genesis-disk")&&registered->bdrv_co_pwritev&&registered->bdrv_co_flush_to_disk,"writable protocol registers read/write/flush callbacks");
    CHECK(open_with(&bs,ok,BDRV_O_RDWR)==0&&genesis_disk_getlength(&bs)==sizeof(backing)&&s.writable,"valid writable geometry and token");
    CHECK(open_with(&bs,"genesis-disk://x123456789abcdef0123456789abcdef/4194304",0)==-EINVAL,"invalid token rejected");
    CHECK(open_with(&bs,"genesis-disk://0123456789abcdef0123456789abcdef/512",0)==-EINVAL,"invalid disk block geometry rejected");
    CHECK(open_with(&bs,"genesis-disk://0123456789abcdef0123456789abcdef/201330688",0)==-EINVAL,"oversized disk rejected");
    CHECK(open_with(&bs,ok,BDRV_O_RDWR)==0,"valid session restored");
    size_t len=2*65536+512;uint8_t *buf=malloc(len);assert(buf);
    QEMUIOVector q={buf,len};for(size_t i=0;i<len;i++)buf[i]=(uint8_t)(i*13+7);
    CHECK(genesis_disk_pwrite(&bs,13,len,&q,0)==0&&writes==3&&largest==65536,"C write splits into bounded chunks");
    memset(buf,0,len);
    CHECK(genesis_disk_pread(&bs,13,len,&q,0)==0&&reads==3,"C read crosses same chunk boundaries");
    bool exact=true;for(size_t i=0;i<len;i++)if(buf[i]!=(uint8_t)(i*13+7)){exact=false;break;}
    CHECK(exact,"exact byte round-trip through callback vectors");
    CHECK(genesis_disk_flush(&bs)==0&&flushes==1,"flush dispatches zero-length mailbox operation");
    CHECK(genesis_disk_pwrite(&bs,s.size-1,2,&q,0)==-EINVAL,"out-of-range write rejected");
    error_code=-ETIMEDOUT;
    CHECK(genesis_disk_pwrite(&bs,0,512,&q,0)==-ETIMEDOUT,"timeout propagated");
    CHECK(genesis_disk_flush(&bs)==-ETIMEDOUT,"flush timeout propagated");
    error_code=-5;CHECK(genesis_disk_pread(&bs,0,512,&q,0)==-EIO,"provider error propagated");
    error_code=0;q.size=1;
    CHECK(genesis_disk_pwrite(&bs,0,512,&q,0)==-EIO,"short write vector rejected");
    CHECK(open_with(&bs,ok,0)==0&&!s.writable&&genesis_disk_pwrite(&bs,0,1,&q,0)==-EROFS,"read-only session cannot write");
    free(buf);printf("%d checks passed (native mock QEMU APIs)\n",checks);return 0;
}
