/* Genesis V147: provider-backed guest physical RAM and CPU leases.
 * Guest RAM stays in a local RAMBlock cache. Pages are filled from and
 * committed to Genesis RAM providers. CPU translation blocks execute only
 * while a Genesis CPU provider lease is held; architectural checkpoints are
 * replicated to CPU providers.
 */
#include "qemu/osdep.h"
#include "qemu/error-report.h"
#include "qapi/error.h"
#include "exec/cpu-common.h"
#include "exec/memory.h"
#include "exec/ram_addr.h"
#include "exec/exec-all.h"
#include "exec/tb-flush.h"
#include "hw/core/cpu.h"
#include "sysemu/cpus.h"
#include "qemu/main-loop.h"
#include "genesis-fabric.h"
#include <emscripten.h>

#define GENESIS_PAGE 4096
#define GENESIS_BATCH 8
#define GENESIS_TIMEOUT_MS 30000
#define GENESIS_CPU_SLICE 1024
#define GENESIS_SNAP_MAX 16384

static RAMBlock *genesis_ram_block;
static uint32_t genesis_page_count;
static uint8_t *genesis_resident;
static uint8_t *genesis_dirty;
static char genesis_ram_token[33];
static char genesis_cpu_token[33];
static bool genesis_ram_on;
static bool genesis_cpu_on;
static bool genesis_loaded;
static uint64_t genesis_fills, genesis_commits, genesis_tb, genesis_epochs;
static uint32_t genesis_slice_left;
static uint8_t genesis_snap[GENESIS_SNAP_MAX];
static uint32_t genesis_snap_len;

EM_JS(void, genesis_publish_cmd, (void), {
    if (typeof DedicatedWorkerGlobalScope !== 'undefined' &&
        globalThis instanceof DedicatedWorkerGlobalScope && !globalThis.genesisCmd) {
        const sab = new SharedArrayBuffer(16);
        globalThis.genesisCmd = new Int32Array(sab);
        globalThis.postMessage({cmd:'genesis-fabric-cmd-v147', buffer:sab});
    }
});

EM_JS(int, genesis_take_cmd, (void), {
    const cmd = globalThis.genesisCmd;
    if (!cmd) return 0;
    return Atomics.exchange(cmd, 0, 0);
});

static void genesis_log(const char *event, uint64_t a, uint64_t b)
{
    FILE *log = fopen("/genesis-fabric.log", "a");
    if (log) {
        fprintf(log, "GENESIS_FABRIC %s %" PRIu64 " %" PRIu64 "\n", event, a, b);
        fclose(log);
    }
}

EM_JS(int, genesis_ram_io_js, (const char *token_ptr, int op, int page, int count,
                               uint8_t *data, int timeout_ms), {
    let channel;
    try {
        const tp = token_ptr >>> 0, ptr = data >>> 0, bytes = count * 4096;
        if (tp > HEAPU8.length || 33 > HEAPU8.length - tp || HEAPU8[tp + 32] !== 0) return -5;
        const token = String.fromCharCode(...HEAPU8.subarray(tp, tp + 32));
        if (!/^[0-9a-f]{32}$/.test(token) || typeof window !== 'undefined' ||
            (typeof crossOriginIsolated !== 'undefined' && !crossOriginIsolated) ||
            (op !== 0 && op !== 1) || !Number.isInteger(page) || page < 0 ||
            !Number.isInteger(count) || count < 1 || count > 8 ||
            ptr > HEAPU8.length || bytes > HEAPU8.length - ptr) return -5;
        const buffer = new SharedArrayBuffer(4 + bytes);
        const flag = new Int32Array(buffer, 0, 1);
        if (op === 1) new Uint8Array(buffer, 4).set(HEAPU8.subarray(ptr, ptr + bytes));
        const message = {cmd:'genesis-ram-io-v147', token:token,
                         op: op === 0 ? 'fill' : 'commit', page:page, count:count, buffer:buffer};
        if (typeof DedicatedWorkerGlobalScope !== 'undefined' &&
            globalThis instanceof DedicatedWorkerGlobalScope) {
            globalThis.postMessage(message);
        } else {
            channel = new BroadcastChannel('genesis-ram-v147:' + token);
            channel.postMessage(message);
        }
        Atomics.wait(flag, 0, 0, timeout_ms);
        if (Atomics.compareExchange(flag, 0, 0, -2) === 0) return -110;
        if (Atomics.load(flag, 0) !== 1) return -5;
        if (op === 0) {
            if (ptr > HEAPU8.length || bytes > HEAPU8.length - ptr) return -5;
            HEAPU8.set(new Uint8Array(buffer, 4), ptr);
        }
        return 0;
    } catch (e) { return -5; }
    finally { if (channel) channel.close(); }
});

EM_JS(int, genesis_cpu_io_js, (const char *token_ptr, int op, uint8_t *data,
                               int length, int timeout_ms), {
    let channel;
    try {
        const tp = token_ptr >>> 0, ptr = data >>> 0;
        if (tp > HEAPU8.length || 33 > HEAPU8.length - tp || HEAPU8[tp + 32] !== 0) return -5;
        const token = String.fromCharCode(...HEAPU8.subarray(tp, tp + 32));
        if (!/^[0-9a-f]{32}$/.test(token) || typeof window !== 'undefined' ||
            (typeof crossOriginIsolated !== 'undefined' && !crossOriginIsolated) ||
            op < 0 || op > 2 || !Number.isInteger(length) || length < 0 || length > 16384 ||
            (length && (ptr > HEAPU8.length || length > HEAPU8.length - ptr))) return -5;
        const buffer = new SharedArrayBuffer(4 + Math.max(length, 4));
        const flag = new Int32Array(buffer, 0, 1);
        if (op === 1 && length) new Uint8Array(buffer, 4).set(HEAPU8.subarray(ptr, ptr + length));
        const message = {cmd:'genesis-cpu-io-v147', token:token,
                         op:['grant','commit','restore'][op], buffer:buffer};
        if (typeof DedicatedWorkerGlobalScope !== 'undefined' &&
            globalThis instanceof DedicatedWorkerGlobalScope) {
            globalThis.postMessage(message);
        } else {
            channel = new BroadcastChannel('genesis-cpu-v147:' + token);
            channel.postMessage(message);
        }
        Atomics.wait(flag, 0, 0, timeout_ms);
        if (Atomics.compareExchange(flag, 0, 0, -2) === 0) return -110;
        if (Atomics.load(flag, 0) !== 1) return -5;
        if (op === 2 && length) {
            if (ptr > HEAPU8.length || length > HEAPU8.length - ptr) return -5;
            HEAPU8.set(new Uint8Array(buffer, 4, length), ptr);
        }
        return 0;
    } catch (e) { return -5; }
    finally { if (channel) channel.close(); }
});

static bool genesis_token_ok(const char *token)
{
    if (!token || strlen(token) != 32) {
        return false;
    }
    for (int i = 0; i < 32; i++) {
        if (!g_ascii_isxdigit(token[i]) || g_ascii_isupper(token[i])) {
            return false;
        }
    }
    return true;
}

void genesis_fabric_load(void)
{
    if (genesis_loaded) {
        return;
    }
    genesis_loaded = true;
    FILE *f = fopen("/genesis-fabric.cfg", "r");
    if (!f) {
        return;
    }
    char line[96];
    unsigned pages = 0;
    while (fgets(line, sizeof(line), f)) {
        if (g_str_has_prefix(line, "ram=")) {
            g_strstrip(line + 4);
            if (genesis_token_ok(line + 4)) {
                memcpy(genesis_ram_token, line + 4, 32);
                genesis_ram_token[32] = 0;
            }
        } else if (g_str_has_prefix(line, "cpu=")) {
            g_strstrip(line + 4);
            if (genesis_token_ok(line + 4)) {
                memcpy(genesis_cpu_token, line + 4, 32);
                genesis_cpu_token[32] = 0;
            }
        } else if (g_str_has_prefix(line, "pages=")) {
            pages = (unsigned)strtoul(line + 6, NULL, 10);
        }
    }
    fclose(f);
    if (genesis_ram_token[0] && pages > 0 && pages <= 65536) {
        genesis_page_count = pages;
        genesis_resident = g_malloc0((pages + 7) / 8);
        genesis_dirty = g_malloc0((pages + 7) / 8);
        genesis_ram_on = true;
        genesis_log("ram-ready", pages, 0);
    }
    if (genesis_cpu_token[0]) {
        genesis_cpu_on = true;
        genesis_slice_left = 0;
        genesis_log("cpu-ready", 0, 0);
    }
}

bool genesis_ram_active(void)
{
    genesis_fabric_load();
    return genesis_ram_on;
}

bool genesis_cpu_active(void)
{
    genesis_fabric_load();
    return genesis_cpu_on;
}

void genesis_ram_register(RAMBlock *block)
{
    genesis_fabric_load();
    if (!genesis_ram_on || !block || !block->host) {
        return;
    }
    if (block->used_length != (ram_addr_t)genesis_page_count * GENESIS_PAGE) {
        return;
    }
    if (genesis_ram_block == block) {
        return;
    }
    genesis_ram_block = block;
    memset(block->host, 0, block->used_length);
    memset(genesis_resident, 0, (genesis_page_count + 7) / 8);
    memset(genesis_dirty, 0, (genesis_page_count + 7) / 8);
    genesis_log("ram-register", block->used_length, 0);
}

static bool genesis_bit(uint8_t *map, uint32_t page)
{
    return map[page >> 3] & (1u << (page & 7));
}

static void genesis_set(uint8_t *map, uint32_t page)
{
    map[page >> 3] |= (1u << (page & 7));
}

static void genesis_clear(uint8_t *map, uint32_t page)
{
    map[page >> 3] &= ~(1u << (page & 7));
}

static void genesis_writeback_range(uint32_t page, uint32_t count)
{
    uint8_t *src = genesis_ram_block->host + (ram_addr_t)page * GENESIS_PAGE;
    if (genesis_ram_io_js(genesis_ram_token, 1, (int)page, (int)count, src, GENESIS_TIMEOUT_MS) != 0) {
        error_report("Genesis RAM commit failed for page %u", page);
        abort();
    }
    for (uint32_t i = 0; i < count; i++) {
        genesis_clear(genesis_dirty, page + i);
    }
    genesis_commits += count;
}

static void genesis_fill_page(uint32_t page)
{
    uint32_t count = 1;
    while (count < GENESIS_BATCH && page + count < genesis_page_count &&
           !genesis_bit(genesis_resident, page + count)) {
        count++;
    }
    uint8_t *dst = genesis_ram_block->host + (ram_addr_t)page * GENESIS_PAGE;
    if (genesis_ram_io_js(genesis_ram_token, 0, (int)page, (int)count, dst, GENESIS_TIMEOUT_MS) != 0) {
        error_report("Genesis RAM fill failed for page %u", page);
        abort();
    }
    for (uint32_t i = 0; i < count; i++) {
        genesis_set(genesis_resident, page + i);
        /* Prefetched neighbors can be modified through an already
         * installed TLB entry, so treat every filled page as dirty. */
        genesis_set(genesis_dirty, page + i);
    }
    genesis_fills += count;
}

static void genesis_mark_dirty_range(ram_addr_t offset, hwaddr len)
{
    if (!len) {
        return;
    }
    ram_addr_t start = offset & ~(ram_addr_t)(GENESIS_PAGE - 1);
    ram_addr_t end = offset + len;
    for (ram_addr_t cur = start; cur < end; cur += GENESIS_PAGE) {
        uint32_t page = cur / GENESIS_PAGE;
        if (page < genesis_page_count && genesis_bit(genesis_resident, page)) {
            genesis_set(genesis_dirty, page);
        }
    }
}

void genesis_ram_ensure(RAMBlock *block, ram_addr_t offset, hwaddr len)
{
    genesis_fabric_load();
    if (!genesis_ram_on) {
        return;
    }
    if (!genesis_ram_block) {
        genesis_ram_register(block);
    }
    if (!genesis_ram_block || block != genesis_ram_block || !len) {
        return;
    }
    if (offset >= block->used_length) {
        return;
    }
    if (len > block->used_length - offset) {
        len = block->used_length - offset;
    }
    ram_addr_t start = offset & ~(ram_addr_t)(GENESIS_PAGE - 1);
    ram_addr_t end = offset + len;
    for (ram_addr_t cur = start; cur < end; ) {
        uint32_t page = cur / GENESIS_PAGE;
        if (!genesis_bit(genesis_resident, page)) {
            genesis_fill_page(page);
        }
        cur = ((ram_addr_t)page + 1) * GENESIS_PAGE;
    }
    /* Conservatively treat ensured pages as dirty so write-back cannot
     * miss stores performed through the TCG TLB fast path. */
    genesis_mark_dirty_range(offset, len);
    if ((genesis_fills & 1023) == 0) {
        genesis_log("ram-progress", genesis_fills, genesis_commits);
    }
}

void genesis_ram_ensure_ptr(void *host, hwaddr len)
{
    if (!genesis_ram_active() || !genesis_ram_block || !host) {
        return;
    }
    uint8_t *p = host;
    if (p < genesis_ram_block->host ||
        p >= genesis_ram_block->host + genesis_ram_block->used_length) {
        return;
    }
    genesis_ram_ensure(genesis_ram_block, p - genesis_ram_block->host, len ? len : 1);
}

static void genesis_writeback_all(void)
{
    if (!genesis_ram_on || !genesis_ram_block) {
        return;
    }
    for (uint32_t page = 0; page < genesis_page_count; ) {
        if (!genesis_bit(genesis_resident, page) || !genesis_bit(genesis_dirty, page)) {
            page++;
            continue;
        }
        uint32_t count = 1;
        while (count < GENESIS_BATCH && page + count < genesis_page_count &&
               genesis_bit(genesis_resident, page + count) &&
               genesis_bit(genesis_dirty, page + count)) {
            count++;
        }
        genesis_writeback_range(page, count);
        page += count;
    }
    genesis_log("ram-writeback", genesis_commits, genesis_fills);
}

static void genesis_drop_cache(CPUState *cpu)
{
    CPUState *it;
    bool unlock = !qemu_mutex_iothread_locked();
    if (unlock) {
        qemu_mutex_lock_iothread();
    }
    genesis_writeback_all();
    if (genesis_ram_block) {
        for (uint32_t page = 0; page < genesis_page_count; page++) {
            uint8_t saved[GENESIS_PAGE];
            uint8_t *src;
            if (!genesis_bit(genesis_resident, page)) {
                continue;
            }
            src = genesis_ram_block->host + (ram_addr_t)page * GENESIS_PAGE;
            memcpy(saved, src, GENESIS_PAGE);
            if (genesis_ram_io_js(genesis_ram_token, 0, (int)page, 1, src, GENESIS_TIMEOUT_MS) != 0 ||
                memcmp(saved, src, GENESIS_PAGE) != 0) {
                error_report("Genesis RAM verify failed for page %u", page);
                abort();
            }
        }
        memset(genesis_ram_block->host, 0, genesis_ram_block->used_length);
    }
    memset(genesis_resident, 0, (genesis_page_count + 7) / 8);
    memset(genesis_dirty, 0, (genesis_page_count + 7) / 8);
    CPU_FOREACH(it) {
        tlb_flush(it);
    }
    if (unlock) {
        qemu_mutex_unlock_iothread();
    }
    /* tb_flush() from the vCPU thread can wait for that same thread to
     * reach a safe point. TLB flush is sufficient here: later RAM fills
     * repopulate the cache before the next data access. */
    genesis_log("ram-drop", genesis_fills, genesis_commits);
}

static uint32_t genesis_pack(CPUState *cpu, uint8_t *out)
{
    CPUArchState *env = cpu_env(cpu);
    uint32_t n = 0;
#define PUT(v) do { memcpy(out + n, &(v), sizeof(v)); n += sizeof(v); } while (0)
    uint32_t magic = 0x55504347;
    PUT(magic);
    PUT(cpu->exception_index);
    PUT(cpu->interrupt_request);
    PUT(cpu->halted);
    for (int i = 0; i < CPU_NB_REGS; i++) {
        PUT(env->regs[i]);
    }
    PUT(env->eip);
    PUT(env->eflags);
    PUT(env->cc_dst); PUT(env->cc_src); PUT(env->cc_src2);
    PUT(env->cc_op); PUT(env->df); PUT(env->hflags); PUT(env->hflags2);
    for (int i = 0; i < 6; i++) {
        PUT(env->segs[i].selector); PUT(env->segs[i].base);
        PUT(env->segs[i].limit); PUT(env->segs[i].flags);
    }
    PUT(env->ldt.selector); PUT(env->ldt.base); PUT(env->ldt.limit); PUT(env->ldt.flags);
    PUT(env->tr.selector); PUT(env->tr.base); PUT(env->tr.limit); PUT(env->tr.flags);
    PUT(env->gdt.base); PUT(env->gdt.limit);
    PUT(env->idt.base); PUT(env->idt.limit);
    for (int i = 0; i < 5; i++) {
        PUT(env->cr[i]);
    }
    PUT(env->efer); PUT(env->a20_mask);
    PUT(env->fpstt); PUT(env->fpus); PUT(env->fpuc);
    memcpy(out + n, env->fptags, sizeof(env->fptags)); n += sizeof(env->fptags);
    memcpy(out + n, env->fpregs, sizeof(env->fpregs)); n += sizeof(env->fpregs);
    PUT(env->mxcsr);
    memcpy(out + n, env->xmm_regs, sizeof(env->xmm_regs)); n += sizeof(env->xmm_regs);
    PUT(env->sysenter_cs); PUT(env->sysenter_esp); PUT(env->sysenter_eip); PUT(env->star);
#ifdef TARGET_X86_64
    PUT(env->lstar); PUT(env->cstar); PUT(env->fmask); PUT(env->kernelgsbase);
#endif
    PUT(env->xcr0);
#undef PUT
    g_assert(n <= GENESIS_SNAP_MAX);
    return n;
}

static void genesis_unpack(CPUState *cpu, const uint8_t *in, uint32_t len)
{
    CPUArchState *env = cpu_env(cpu);
    uint32_t n = 0;
#define GET(v) do { memcpy(&(v), in + n, sizeof(v)); n += sizeof(v); } while (0)
    uint32_t magic = 0;
    GET(magic);
    g_assert(magic == 0x55504347);
    GET(cpu->exception_index);
    GET(cpu->interrupt_request);
    GET(cpu->halted);
    for (int i = 0; i < CPU_NB_REGS; i++) {
        GET(env->regs[i]);
    }
    GET(env->eip);
    GET(env->eflags);
    GET(env->cc_dst); GET(env->cc_src); GET(env->cc_src2);
    GET(env->cc_op); GET(env->df); GET(env->hflags); GET(env->hflags2);
    for (int i = 0; i < 6; i++) {
        GET(env->segs[i].selector); GET(env->segs[i].base);
        GET(env->segs[i].limit); GET(env->segs[i].flags);
    }
    GET(env->ldt.selector); GET(env->ldt.base); GET(env->ldt.limit); GET(env->ldt.flags);
    GET(env->tr.selector); GET(env->tr.base); GET(env->tr.limit); GET(env->tr.flags);
    GET(env->gdt.base); GET(env->gdt.limit);
    GET(env->idt.base); GET(env->idt.limit);
    for (int i = 0; i < 5; i++) {
        GET(env->cr[i]);
    }
    GET(env->efer); GET(env->a20_mask);
    GET(env->fpstt); GET(env->fpus); GET(env->fpuc);
    memcpy(env->fptags, in + n, sizeof(env->fptags)); n += sizeof(env->fptags);
    memcpy(env->fpregs, in + n, sizeof(env->fpregs)); n += sizeof(env->fpregs);
    GET(env->mxcsr);
    memcpy(env->xmm_regs, in + n, sizeof(env->xmm_regs)); n += sizeof(env->xmm_regs);
    GET(env->sysenter_cs); GET(env->sysenter_esp); GET(env->sysenter_eip); GET(env->star);
#ifdef TARGET_X86_64
    GET(env->lstar); GET(env->cstar); GET(env->fmask); GET(env->kernelgsbase);
#endif
    GET(env->xcr0);
#undef GET
    g_assert(n == len);
    tlb_flush(cpu);
}

static void genesis_cpu_checkpoint(CPUState *cpu)
{
    genesis_snap_len = genesis_pack(cpu, genesis_snap);
    if (genesis_cpu_io_js(genesis_cpu_token, 1, genesis_snap, (int)genesis_snap_len,
                          GENESIS_TIMEOUT_MS) != 0) {
        error_report("Genesis CPU checkpoint failed");
        abort();
    }
    genesis_epochs++;
}

static void genesis_cpu_restore(CPUState *cpu)
{
    if (!genesis_snap_len) {
        genesis_snap_len = genesis_pack(cpu, genesis_snap);
    }
    if (genesis_cpu_io_js(genesis_cpu_token, 2, genesis_snap, (int)genesis_snap_len,
                          GENESIS_TIMEOUT_MS) != 0) {
        error_report("Genesis CPU restore failed");
        abort();
    }
    genesis_unpack(cpu, genesis_snap, genesis_snap_len);
    genesis_log("cpu-restore", genesis_epochs, genesis_tb);
}

void genesis_fabric_poll(CPUState *cpu)
{
    int cmd;
    genesis_fabric_load();
    genesis_publish_cmd();
    cmd = genesis_take_cmd();
    if (cmd == 1) {
        genesis_writeback_all();
    } else if (cmd == 2) {
        genesis_drop_cache(cpu);
    } else if (cmd == 3 && cpu) {
        genesis_cpu_restore(cpu);
    } else if (cmd == 4 && cpu) {
        genesis_cpu_checkpoint(cpu);
    }
}

void genesis_cpu_before_tb(CPUState *cpu)
{
    if (!genesis_cpu_active()) {
        return;
    }
    genesis_fabric_poll(cpu);
    if (genesis_slice_left == 0) {
        uint8_t grant[4] = {0};
        if (genesis_cpu_io_js(genesis_cpu_token, 0, grant, 4, GENESIS_TIMEOUT_MS) != 0) {
            error_report("Genesis CPU lease grant failed");
            abort();
        }
        genesis_slice_left = GENESIS_CPU_SLICE;
    }
}

void genesis_cpu_after_tb(CPUState *cpu)
{
    if (!genesis_cpu_on) {
        return;
    }
    genesis_tb++;
    if (genesis_slice_left) {
        genesis_slice_left--;
    }
    if (genesis_slice_left == 0) {
        genesis_cpu_checkpoint(cpu);
        if ((genesis_epochs & 15) == 0) {
            genesis_log("cpu-progress", genesis_tb, genesis_epochs);
        }
    }
}
