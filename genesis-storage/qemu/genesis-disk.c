/* Genesis writable disk protocol candidate, targeting QEMU 8.2.0 wasm32.
 * SPDX-License-Identifier: GPL-2.0-or-later
 * This is separate from the already tested read-only Genesis boot ISO.
 */
#include "qemu/osdep.h"
#include "qapi/error.h"
#include "qapi/qmp/qdict.h"
#include "qemu/module.h"
#include "qemu/iov.h"
#include "block/block-io.h"
#include "block/block_int.h"
#include <emscripten.h>

#define GENESIS_DISK_MAX (192 * 1024 * 1024)
#define GENESIS_DISK_IO_MAX (64 * 1024)
#define GENESIS_DISK_TIMEOUT 30000
enum { GENESIS_DISK_READ = 0, GENESIS_DISK_WRITE = 1, GENESIS_DISK_FLUSH = 2 };
typedef struct GenesisDiskState {
    char token[33];
    int64_t size;
    bool writable;
} GenesisDiskState;

EM_JS(int, genesis_disk_io_js, (const char *token_ptr, int op, int offset, int count, uint8_t *data, int timeout_ms), {
    // BEGIN_GENESIS_DISK_MAILBOX_JS
    let channel;
    try {
        const tp = token_ptr >>> 0, ptr = data >>> 0;
        if (tp > HEAPU8.length || 33 > HEAPU8.length - tp || HEAPU8[tp+32] !== 0) return -5;
        const token = String.fromCharCode(...HEAPU8.subarray(tp,tp+32));
        if (!/^[0-9a-f]{32}$/.test(token) || typeof window !== 'undefined' ||
            (typeof crossOriginIsolated !== 'undefined' && !crossOriginIsolated) ||
            !Number.isInteger(op) || op < 0 || op > 2 ||
            !Number.isInteger(offset) || offset < 0 || !Number.isInteger(count) ||
            !Number.isInteger(timeout_ms) || timeout_ms < 1 || timeout_ms > 30000 ||
            (op === 2 ? (offset !== 0 || count !== 0) :
              (count < 1 || count > 65536 || ptr > HEAPU8.length || count > HEAPU8.length-ptr))) return -5;
        const buffer = new SharedArrayBuffer(4 + count), flag = new Int32Array(buffer, 0, 1);
        if (op === 1) new Uint8Array(buffer,4).set(HEAPU8.subarray(ptr,ptr+count));
        const message = {cmd:'genesis-disk-io-v146',token:token,op:['read','write','flush'][op],offset:offset,length:count,buffer:buffer};
        if (typeof DedicatedWorkerGlobalScope !== 'undefined' && globalThis instanceof DedicatedWorkerGlobalScope) {
            globalThis.postMessage(message);
        } else {
            channel = new BroadcastChannel('genesis-disk-v146:'+token);
            channel.postMessage(message);
        }
        Atomics.wait(flag,0,0,timeout_ms);
        if (Atomics.compareExchange(flag,0,0,-2) === 0) return -110;
        if (Atomics.load(flag,0) !== 1) return -5;
        if (op === 0) {
            if (ptr > HEAPU8.length || count > HEAPU8.length-ptr) return -5;
            HEAPU8.set(new Uint8Array(buffer,4),ptr);
        }
        return 0;
    } catch (e) { return -5; }
    finally { if(channel)channel.close(); }
    // END_GENESIS_DISK_MAILBOX_JS
});

static void genesis_disk_parse(const char *filename, QDict *options, Error **errp)
{
    if (!g_str_has_prefix(filename, "genesis-disk://")) {
        error_setg(errp, "Expected genesis-disk://<session>/<size>");
    }
}
static int genesis_disk_open(BlockDriverState *bs, QDict *options, int flags, Error **errp)
{
    GenesisDiskState *s=bs->opaque;
    const char *filename=qdict_get_try_str(options,"filename"), *prefix="genesis-disk://";
    char *end=NULL;
    guint64 size;
    if (!filename || !g_str_has_prefix(filename,prefix)) goto invalid;
    filename+=strlen(prefix);
    if (strlen(filename)<34 || filename[32]!='/') goto invalid;
    for (int i=0;i<32;i++) {
        if (!((filename[i]>='0'&&filename[i]<='9')||(filename[i]>='a'&&filename[i]<='f'))) goto invalid;
    }
    if (!g_ascii_isdigit(filename[33])) goto invalid;
    errno=0;
    size=g_ascii_strtoull(filename+33,&end,10);
    if (errno||*end||!size||size>GENESIS_DISK_MAX||size%4096) goto invalid;
    memcpy(s->token,filename,32);
    s->token[32]=0;s->size=size;s->writable=!!(flags&BDRV_O_RDWR);
    qdict_del(options,"filename");
    return 0;
invalid:
    error_setg(errp,"Invalid Genesis disk session or geometry");
    return -EINVAL;
}
static int64_t coroutine_fn genesis_disk_getlength(BlockDriverState *bs)
{
    GenesisDiskState *s=bs->opaque;
    return s->size;
}
static int genesis_disk_error(int ret)
{
    return ret==-ETIMEDOUT?-ETIMEDOUT:-EIO;
}
static int coroutine_fn genesis_disk_transfer(BlockDriverState *bs,int64_t offset,int64_t bytes,
                                             QEMUIOVector *qiov,bool write)
{
    GenesisDiskState *s=bs->opaque;
    if (write&&!s->writable) return -EROFS;
    if (offset<0||bytes<0||offset>s->size||bytes>s->size-offset) return -EINVAL;
    for (int64_t done=0;done<bytes;) {
        int count=MIN(bytes-done,GENESIS_DISK_IO_MAX);
        g_autofree uint8_t *buf=g_malloc(count);
        if(write&&qemu_iovec_to_buf(qiov,done,buf,count)!=(size_t)count) return -EIO;
        int ret=genesis_disk_io_js(s->token,write?GENESIS_DISK_WRITE:GENESIS_DISK_READ,
                                  offset+done,count,buf,GENESIS_DISK_TIMEOUT);
        if (ret) return genesis_disk_error(ret);
        if(!write&&qemu_iovec_from_buf(qiov,done,buf,count)!=(size_t)count) return -EIO;
        done+=count;
    }
    return 0;
}
static int coroutine_fn genesis_disk_pread(BlockDriverState *bs,int64_t offset,int64_t bytes,QEMUIOVector *qiov,BdrvRequestFlags flags)
{
    return genesis_disk_transfer(bs,offset,bytes,qiov,false);
}
static int coroutine_fn genesis_disk_pwrite(BlockDriverState *bs,int64_t offset,int64_t bytes,QEMUIOVector *qiov,BdrvRequestFlags flags)
{
    return genesis_disk_transfer(bs,offset,bytes,qiov,true);
}
static int coroutine_fn genesis_disk_flush(BlockDriverState *bs)
{
    GenesisDiskState *s=bs->opaque;
    if(!s->writable) return 0;
    int ret=genesis_disk_io_js(s->token,GENESIS_DISK_FLUSH,0,0,NULL,GENESIS_DISK_TIMEOUT);
    return ret?genesis_disk_error(ret):0;
}
static BlockDriver genesis_disk_driver={
    .format_name="genesis-disk",
    .protocol_name="genesis-disk",
    .bdrv_needs_filename=true,
    .instance_size=sizeof(GenesisDiskState),
    .bdrv_file_open=genesis_disk_open,
    .bdrv_parse_filename=genesis_disk_parse,
    .bdrv_co_getlength=genesis_disk_getlength,
    .bdrv_co_preadv=genesis_disk_pread,
    .bdrv_co_pwritev=genesis_disk_pwrite,
    .bdrv_co_flush_to_disk=genesis_disk_flush,
};
static void genesis_disk_init(void){bdrv_register(&genesis_disk_driver);}
block_init(genesis_disk_init);
