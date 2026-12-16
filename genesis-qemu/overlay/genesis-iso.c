/* Genesis V145: read-only QEMU ISO protocol, targeting ktock/qemu-wasm 8.2.0.
 * SPDX-License-Identifier: GPL-2.0-or-later
 * The browser UI owns the Genesis session; a real QEMU worker blocks only its
 * own thread on a bounded synchronous read. No Asyncify or worker injection
 * is required by this import. QEMU itself still needs its upstream build flags.
 */
#include "qemu/osdep.h"
#include "qapi/error.h"
#include "qapi/qmp/qdict.h"
#include "qemu/module.h"
#include "qemu/iov.h"
#include "block/block-io.h"
#include "block/block_int.h"
#include <emscripten.h>

#define GENESIS_ISO_LIMIT (64 * 1024 * 1024)
#define GENESIS_READ_LIMIT (1024 * 1024)
#define GENESIS_TIMEOUT_MS 30000

typedef struct GenesisISOState {
    char token[33];
    int64_t size;
    unsigned trace_reads;
} GenesisISOState;

/* Bounded startup/protocol diagnostics for the browser acceptance build.
 * Never log the transient session token or returned storage bytes. */
static void genesis_trace(const char *event, int64_t a, int64_t b)
{
#ifdef __EMSCRIPTEN__
    FILE *log = fopen("/genesis-driver.log", "a");
    if (log) {
        fprintf(log, "GENESIS_DRIVER %s %" PRId64 " %" PRId64 "\n",
                event, a, b);
        fclose(log);
    }
#endif
}

EM_JS(int, genesis_iso_read_js, (const char *token_ptr, int offset, int count, uint8_t *dest, int timeout_ms), {
    // BEGIN_GENESIS_MAILBOX_JS
    let channel;
    try {
        const tp = token_ptr >>> 0;
        if (tp > HEAPU8.length || 33 > HEAPU8.length - tp || HEAPU8[tp+32] !== 0) return -5;
        const token = String.fromCharCode(...HEAPU8.subarray(tp,tp+32));
        const ptr = dest >>> 0;
        if (!/^[0-9a-f]{32}$/.test(token) || typeof window !== 'undefined' ||
            (typeof crossOriginIsolated !== 'undefined' && !crossOriginIsolated) ||
            !Number.isInteger(offset) || offset < 0 ||
            !Number.isInteger(count) || count < 1 || count > 1048576 ||
            ptr > HEAPU8.length || count > HEAPU8.length - ptr) return -5;
        const buffer = new SharedArrayBuffer(4 + count);
        const flag = new Int32Array(buffer, 0, 1);
        // Chromium does not deliver the BroadcastChannel request while the
        // calling worker is blocked on Atomics.wait. A direct message to the
        // dedicated worker's owner reliably arrives. The Node-only harness
        // retains BroadcastChannel for source-extracted ABI regression tests.
        if (typeof DedicatedWorkerGlobalScope !== 'undefined' &&
            globalThis instanceof DedicatedWorkerGlobalScope) {
            globalThis.postMessage({cmd:'genesis-iso-read-v146', token:token,
                                     op:'read', offset:offset, length:count, buffer:buffer});
        } else {
            channel = new BroadcastChannel('genesis-iso-v145:' + token);
            channel.postMessage({op:'read', offset:offset, length:count, buffer:buffer});
        }
        Atomics.wait(flag, 0, 0, timeout_ms);
        if (Atomics.compareExchange(flag, 0, 0, -2) === 0) return -110;
        if (Atomics.load(flag, 0) !== 1) return -5;
        if (ptr > HEAPU8.length || count > HEAPU8.length - ptr) return -5;
        HEAPU8.set(new Uint8Array(buffer, 4), ptr);
        return 0;
    } catch (e) { return -5; }
    finally { if (channel) channel.close(); }
    // END_GENESIS_MAILBOX_JS
});

static void genesis_parse(const char *filename, QDict *options, Error **errp)
{
    if (!g_str_has_prefix(filename, "genesis-iso://")) {
        error_setg(errp, "Expected genesis-iso://<session>/<verified image size>");
        return;
    }
    /* QEMU retains filename because bdrv_needs_filename is true. */
}

static int genesis_open(BlockDriverState *bs, QDict *options, int flags, Error **errp)
{
    GenesisISOState *s = bs->opaque;
    const char *filename = qdict_get_try_str(options, "filename");
    const char *prefix = "genesis-iso://";
    char *end = NULL;
    guint64 size;

    genesis_trace("open-enter", flags, filename != NULL);
    if (flags & BDRV_O_RDWR) {
        error_setg(errp, "Genesis ISO is read-only");
        return -EROFS;
    }
    if (!filename || !g_str_has_prefix(filename, prefix)) {
        error_setg(errp, "Genesis ISO filename is missing or invalid");
        return -EINVAL;
    }
    filename += strlen(prefix);
    if (strlen(filename) < 34 || filename[32] != '/') {
        error_setg(errp, "Invalid Genesis ISO session");
        return -EINVAL;
    }
    for (int i = 0; i < 32; i++) {
        if (!((filename[i] >= '0' && filename[i] <= '9') ||
              (filename[i] >= 'a' && filename[i] <= 'f'))) {
            error_setg(errp, "Invalid Genesis ISO session");
            return -EINVAL;
        }
    }
    memcpy(s->token, filename, 32);
    s->token[32] = 0;
    filename += 33;
    if (!g_ascii_isdigit(*filename)) {
        error_setg(errp, "Invalid Genesis ISO size");
        return -EINVAL;
    }
    errno = 0;
    size = g_ascii_strtoull(filename, &end, 10);
    if (errno || *end || !size || size > GENESIS_ISO_LIMIT || size % 512) {
        error_setg(errp, "Invalid Genesis ISO sector-aligned size");
        return -EINVAL;
    }
    s->size = size;
    genesis_trace("open-ok", s->size, 0);
    qdict_del(options, "filename");
    return 0;
}

static int64_t coroutine_fn genesis_getlength(BlockDriverState *bs)
{
    GenesisISOState *s = bs->opaque;
    return s->size;
}

static int coroutine_fn genesis_pread(BlockDriverState *bs, int64_t offset,
                                    int64_t bytes, QEMUIOVector *qiov,
                                    BdrvRequestFlags flags)
{
    GenesisISOState *s = bs->opaque;
    int64_t done = 0;
    bool trace = s->trace_reads++ < 12;
    if (trace) {
        genesis_trace("pread-enter", offset, bytes);
    }
    if (offset < 0 || bytes < 0 || offset > s->size || bytes > s->size - offset) {
        return -EINVAL;
    }
    while (done < bytes) {
        int count = MIN(bytes - done, GENESIS_READ_LIMIT);
        g_autofree uint8_t *buf = g_malloc(count);
        int ret = genesis_iso_read_js(s->token, offset + done, count, buf,
                                      GENESIS_TIMEOUT_MS);
        if (ret != 0) {
            if (trace) { genesis_trace("pread-error", ret, offset + done); }
            return ret == -ETIMEDOUT ? -ETIMEDOUT : -EIO;
        }
        if (qemu_iovec_from_buf(qiov, done, buf, count) != (size_t)count) {
            return -EIO;
        }
        done += count;
    }
    if (trace) { genesis_trace("pread-ok", offset, bytes); }
    return 0;
}

static BlockDriver genesis_iso_driver = {
    .format_name = "genesis-iso",
    .protocol_name = "genesis-iso",
    .bdrv_needs_filename = true,
    .instance_size = sizeof(GenesisISOState),
    .bdrv_file_open = genesis_open,
    .bdrv_parse_filename = genesis_parse,
    .bdrv_co_getlength = genesis_getlength,
    .bdrv_co_preadv = genesis_pread,
};

static void genesis_iso_init(void)
{
    bdrv_register(&genesis_iso_driver);
    genesis_trace("registered", 0, 0);
}
block_init(genesis_iso_init);
