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
#include "exec/cpu-all.h"
#include "exec/tb-flush.h"
#include "tcg/startup.h"
#include "hw/core/cpu.h"
#include "sysemu/cpus.h"
#include "qemu/main-loop.h"
#include "genesis-fabric.h"
#include "genesis-serial.h"
#include "sysemu/sysemu.h"
#include "chardev/char.h"
#include "qemu/thread.h"
#include "qemu/rcu.h"
#include "qemu/timer.h"
#include "qemu/notify.h"
#include "sysemu/tcg.h"
#include "tcg/wasm32.h"
#include "tcg/tcg.h"
#include "hw/i386/apic_internal.h"
#include "target/i386/cpu.h"
int tcg_cpus_exec(CPUState *cpu);
#include "exec/exec-all.h"
#include <emscripten.h>
#include <emscripten/threading.h>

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

/* Live diagnostics. The page reads this SharedArrayBuffer; the CPU provider
 * thread updates it without touching the guest filesystem. */
enum {
    GD_MAGIC = 0, GD_OWNER, GD_LEASE_HELD, GD_GRANTS, GD_RELEASES,
    GD_RAM_FILL_OUT, GD_RAM_WB_OUT, GD_RAM_REQ, GD_RAM_RESP,
    GD_CPU_REQ, GD_CPU_RESP, GD_WAIT, GD_NOTIFY, GD_WAIT_THREAD,
    GD_LOCK_OWNER, GD_LOCK_WAITER, GD_CIRCULAR, GD_TB, GD_EPOCH,
    GD_IRQ, GD_TIMER, GD_DIRTY, GD_RESIDENT, GD_EXEC_PROVIDER,
    GD_PROVIDER_TB0, GD_PROVIDER_BEAT0 = GD_PROVIDER_TB0 + 4,
    GD_EXEC_RET = GD_PROVIDER_BEAT0 + 4, GD_IRQMASK, GD_EXITREQ, GD_HALTED,
    GD_BEFORE, GD_EIP, GD_SERIAL,
    GD_HALTED_LIVE, GD_IRQREQ, GD_VCLK, GD_HCLK, GD_PHASE,
    GD_APIC_INIT, GD_APIC_EXPIRY, GD_TIMER_PENDING, GD_MACHINE_READY,
    GD_CPU_THREAD, GD_LIVE_EIP, GD_CAN_RUN, GD_RUNNING_OWNER, GD_WAKEUPS,
    GD_SUPERVISOR, GD_ISSELF, GD_POLL, GD_HARDSEEN, GD_EFLAGS,
    GD_POLLSELF, GD_TPR, GD_IRR, GD_ISR, GD_PPR, GD_APIC_ON,
    GD_TIMER_HANDLER,     GD_EXITCHECK, GD_CLEARED, GD_EXCP,     GD_LOOKUP, GD_TBMISS, GD_TBHIT,     GD_GEN,     GD_EXCPCOUNT, GD_LASTEXCP, GD_CR2,     GD_FLUSH, GD_FLUSHDONE,
    GD_WORDS = GD_FLUSHDONE + 1
};
static uint32_t genesis_diag[GD_WORDS];
static int genesis_owner_index;
static uint32_t genesis_ram_req, genesis_ram_resp, genesis_cpu_req, genesis_cpu_resp;
static uint32_t genesis_waits, genesis_notifies;
static int genesis_lock_owner = -1;
static int genesis_waiter_thread = -1;

#define GENESIS_CPU_PROVIDERS 4
static QemuMutex genesis_exec_lock;
static QemuCond genesis_exec_cond;
static bool genesis_exec_sync_ready;
static QemuThread genesis_provider_threads[GENESIS_CPU_PROVIDERS];
static bool genesis_providers_started;
static Notifier genesis_machine_init_done;
static bool genesis_machine_notifier_added;
static volatile int genesis_machine_ready;
static CPUState *genesis_sample_cpu;
static uint32_t genesis_phase;
static uint32_t genesis_wakeups;
static uint32_t genesis_supervisor_beats;
static TCGContext *genesis_shared_tcg;
static bool genesis_tcg_registered;
static int genesis_tcg_owner = -1;
static int genesis_running_owner = -1;
static int genesis_owner_request;
static void genesis_on_machine_init_done(Notifier *notifier, void *data);
static uint32_t genesis_bitmap_count(uint8_t *map);
static void genesis_reprotect_ram(void);
static void genesis_reprotect_page(uint32_t page);
static CPUState *genesis_exec_cpu;
static int genesis_exec_kind;
static int genesis_exec_result;
static int genesis_exec_state; /* 0 idle, 1 requested, 2 running, 3 done */
static int genesis_exec_owner;
static uint64_t genesis_provider_tb[GENESIS_CPU_PROVIDERS];
static uint64_t genesis_provider_beat[GENESIS_CPU_PROVIDERS];
static __thread int genesis_tls_provider = -1;
static bool genesis_transfer_pending;

static int genesis_thread_id(void)
{
    return genesis_tls_provider >= 0 ? genesis_tls_provider : 100;
}

EM_JS(void, genesis_publish_cmd, (void), {
    if (typeof DedicatedWorkerGlobalScope !== 'undefined' &&
        globalThis instanceof DedicatedWorkerGlobalScope && !globalThis.genesisCmd) {
        const sab = new SharedArrayBuffer(16);
        globalThis.genesisCmd = new Int32Array(sab);
        globalThis.postMessage({cmd:'genesis-fabric-cmd-v147', buffer:sab});
    }
});

EM_JS(void, genesis_listen_cmd, (void), {
    if (globalThis.genesisCmdListen) return;
    globalThis.genesisCmdListen = true;
    globalThis.addEventListener('message', event => {
        const m = event.data;
        if (m && m.cmd === 'genesis-fabric-cmd-set' && m.buffer instanceof SharedArrayBuffer) {
            globalThis.genesisCmd = new Int32Array(m.buffer);
        }
        if (m && m.cmd === 'genesis-fabric-ctrl-set' && m.buffer instanceof SharedArrayBuffer) {
            globalThis.genesisCtrl = new Int32Array(m.buffer);
        }
    });
});

EM_JS(void, genesis_publish_ctrl, (void), {
    if (typeof DedicatedWorkerGlobalScope !== 'undefined' &&
        globalThis instanceof DedicatedWorkerGlobalScope && !globalThis.genesisCtrl) {
        const sab = new SharedArrayBuffer(16);
        globalThis.genesisCtrl = new Int32Array(sab);
        globalThis.postMessage({cmd:'genesis-fabric-ctrl-v147', buffer:sab});
    }
});

EM_JS(int, genesis_cmd_owner, (void), {
    const cmd = globalThis.genesisCmd;
    if (cmd) return Atomics.load(cmd, 1) | 0;
    const ctrl = globalThis.genesisCtrl;
    if (!ctrl) return 0;
    return Atomics.load(ctrl, 0) | 0;
});

EM_JS(int, genesis_take_cmd, (void), {
    const cmd = globalThis.genesisCmd;
    if (!cmd) return 0;
    return Atomics.exchange(cmd, 0, 0);
});

EM_JS(void, genesis_publish_diag, (const uint32_t *words, int count), {
    if (typeof DedicatedWorkerGlobalScope === 'undefined' ||
        !(globalThis instanceof DedicatedWorkerGlobalScope)) return;
    if (!globalThis.genesisDiag) {
        const sab = new SharedArrayBuffer(count * 4);
        globalThis.genesisDiag = new Int32Array(sab);
        globalThis.postMessage({cmd:'genesis-fabric-diag-v147', buffer:sab});
    }
    const view = globalThis.genesisDiag;
    const src = words >>> 0;
    for (let i = 0; i < count; i++) {
        Atomics.store(view, i, HEAP32[(src >> 2) + i] | 0);
    }
});

static void genesis_log(const char *event, uint64_t a, uint64_t b)
{
    FILE *log = fopen("/genesis-fabric.log", "a");
    if (log) {
        fprintf(log, "GENESIS_FABRIC %s %" PRIu64 " %" PRIu64 "\n", event, a, b);
        fclose(log);
    }
}

static uintptr_t genesis_serial_hd_seen;

static void genesis_log_serial_label(const char *where)
{
    Chardev *hd = serial_hd(0);
    if (!genesis_serial_hd_seen && hd) {
        genesis_serial_hd_seen = (uintptr_t)hd;
    }
    FILE *mirror = fopen("/genesis-serial-mirror.log", "a");
    if (mirror) {
        fprintf(mirror, "label %s hd %lu text %s fills %lu tid %d\n", where,
                (unsigned long)(uintptr_t)hd,
                hd && hd->label ? hd->label : "null",
                (unsigned long)genesis_fills, qemu_get_thread_id());
        fclose(mirror);
    }
}

void genesis_note_serial_where(const char *where)
{
    genesis_log_serial_label(where);
}

extern Chardev ***genesis_serial_hds_slot(void);
extern int genesis_serial_hds_count(void);

void genesis_note_serial_slots(const char *where)
{
    Chardev ***slot = genesis_serial_hds_slot();
    Chardev **array = slot ? *slot : NULL;
    FILE *mirror = fopen("/genesis-serial-mirror.log", "a");
    if (mirror) {
        fprintf(mirror, "slots %s array %lu hd0 %lu count %d\n", where,
                (unsigned long)(uintptr_t)array,
                (unsigned long)(uintptr_t)(array ? array[0] : NULL),
                genesis_serial_hds_count());
        fclose(mirror);
    }
}

void genesis_note_apic_id(unsigned long id, void *table)
{
    FILE *mirror = fopen("/genesis-serial-mirror.log", "a");
    if (mirror) {
        fprintf(mirror, "apic-id %lu table %lu\n", id, (unsigned long)(uintptr_t)table);
        fclose(mirror);
    }
}

void genesis_note_serial_ram_ptr(void *ptr, unsigned long addr)
{
    static bool logged;
    if (!logged) {
        logged = true;
        genesis_log_serial_label("after-first-ram-ptr");
        FILE *mirror = fopen("/genesis-serial-mirror.log", "a");
        if (mirror) {
            fprintf(mirror, "ram-ptr %lu addr %lu host %lu\n",
                    (unsigned long)(uintptr_t)ptr, addr,
                    (unsigned long)(uintptr_t)(genesis_ram_block ? genesis_ram_block->host : NULL));
            fclose(mirror);
        }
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
        const buffer = new SharedArrayBuffer(4 + Math.max(length, 16));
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
        if (op === 0 && length >= 8) {
            HEAPU8.set(new Uint8Array(buffer, 4, Math.min(length, 16)), ptr);
        }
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
    if (genesis_cpu_on && !genesis_machine_notifier_added) {
        genesis_machine_init_done.notify = genesis_on_machine_init_done;
        genesis_machine_notifier_added = true;
        qemu_add_machine_init_done_notifier(&genesis_machine_init_done);
    }
    genesis_log_serial_label("after-load");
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
    genesis_log_serial_label("before-ram-zero");
    memset(block->host, 0, block->used_length);
    genesis_log_serial_label("after-ram-zero");
    memset(genesis_resident, 0, (genesis_page_count + 7) / 8);
    memset(genesis_dirty, 0, (genesis_page_count + 7) / 8);
    genesis_reprotect_ram();
    genesis_log_serial_label("after-bitmap-zero");
    genesis_log("ram-register", block->used_length, 0);
    genesis_log_serial_label("after-ram-log");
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
    genesis_ram_req++;
    genesis_waits++;
    genesis_diag[GD_RAM_WB_OUT] = 1;
    genesis_diag[GD_WAIT_THREAD] = genesis_thread_id();
    if (genesis_ram_io_js(genesis_ram_token, 1, (int)page, (int)count, src, GENESIS_TIMEOUT_MS) != 0) {
        error_report("Genesis RAM commit failed for page %u", page);
        abort();
    }
    for (uint32_t i = 0; i < count; i++) {
        genesis_clear(genesis_dirty, page + i);
    }
    genesis_commits += count;
    genesis_ram_resp++;
    genesis_notifies++;
    genesis_diag[GD_RAM_WB_OUT] = 0;
    genesis_diag[GD_WAIT_THREAD] = -1;
}

static void genesis_fill_page(uint32_t page)
{
    uint32_t count = 1;
    while (count < GENESIS_BATCH && page + count < genesis_page_count &&
           !genesis_bit(genesis_resident, page + count)) {
        count++;
    }
    uint8_t *dst = genesis_ram_block->host + (ram_addr_t)page * GENESIS_PAGE;
    genesis_phase = 4;
    genesis_ram_req++;
    genesis_waits++;
    genesis_diag[GD_RAM_FILL_OUT] = 1;
    genesis_diag[GD_WAIT_THREAD] = genesis_thread_id();
    if (genesis_ram_io_js(genesis_ram_token, 0, (int)page, (int)count, dst, GENESIS_TIMEOUT_MS) != 0) {
        error_report("Genesis RAM fill failed for page %u", page);
        abort();
    }
    for (uint32_t i = 0; i < count; i++) {
        genesis_set(genesis_resident, page + i);
        genesis_reprotect_page(page + i);
    }
    genesis_fills += count;
    genesis_ram_resp++;
    genesis_notifies++;
    genesis_diag[GD_RAM_FILL_OUT] = 0;
    genesis_diag[GD_WAIT_THREAD] = -1;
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
    static bool genesis_ensure_logged;
    bool first_ensure = !genesis_ensure_logged;
    if (first_ensure) {
        genesis_ensure_logged = true;
        genesis_log_serial_label("first-ensure");
        FILE *mirror = fopen("/genesis-serial-mirror.log", "a");
        if (mirror) {
            fprintf(mirror, "ensure-args block %lu host %lu used %lu offset %lu len %lu\n",
                    (unsigned long)(uintptr_t)block,
                    (unsigned long)(uintptr_t)(block ? block->host : NULL),
                    (unsigned long)(block ? block->used_length : 0),
                    (unsigned long)offset, (unsigned long)len);
            fclose(mirror);
        }
    }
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
    if (first_ensure) {
        genesis_log_serial_label("first-ensure-done");
    }
    if ((genesis_fills & 1023) == 0) {
        genesis_log("ram-progress", genesis_fills, genesis_commits);
    }
}

void genesis_ram_note_write(ram_addr_t addr, hwaddr len)
{
    ram_addr_t base, end;

    genesis_fabric_load();
    if (!genesis_ram_on || !genesis_ram_block || !len) {
        return;
    }
    base = genesis_ram_block->offset;
    end = base + genesis_ram_block->used_length;
    if (addr >= end || addr + len <= base) {
        return;
    }
    if (addr < base) {
        len -= base - addr;
        addr = base;
    }
    if (addr + len > end) {
        len = end - addr;
    }
    genesis_mark_dirty_range(addr - base, len);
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

static void genesis_reprotect_page(uint32_t page)
{
    CPUState *cpu;
    ram_addr_t start;

    if (!genesis_ram_block || !genesis_ram_block->host || page >= genesis_page_count) {
        return;
    }
    start = genesis_ram_block->offset + (ram_addr_t)page * GENESIS_PAGE;
    cpu_physical_memory_test_and_clear_dirty(start, GENESIS_PAGE, DIRTY_MEMORY_CODE);
    cpu_physical_memory_test_and_clear_dirty(start, GENESIS_PAGE, DIRTY_MEMORY_VGA);
    cpu_physical_memory_test_and_clear_dirty(start, GENESIS_PAGE, DIRTY_MEMORY_MIGRATION);
    CPU_FOREACH(cpu) {
        tlb_reset_dirty(cpu, (ram_addr_t)(uintptr_t)(genesis_ram_block->host +
                        (ram_addr_t)page * GENESIS_PAGE), GENESIS_PAGE);
    }
}

static void genesis_reprotect_ram(void)
{
    CPUState *cpu;
    ram_addr_t start, length;

    if (!genesis_ram_block || !genesis_ram_block->host) {
        return;
    }
    start = genesis_ram_block->offset;
    length = genesis_ram_block->used_length;
    /* Clear QEMU dirty bits so the next guest store takes the notdirty
     * path, including stores that previously used a writable TLB entry. */
    cpu_physical_memory_test_and_clear_dirty(start, length, DIRTY_MEMORY_CODE);
    cpu_physical_memory_test_and_clear_dirty(start, length, DIRTY_MEMORY_VGA);
    cpu_physical_memory_test_and_clear_dirty(start, length, DIRTY_MEMORY_MIGRATION);
    CPU_FOREACH(cpu) {
        tlb_reset_dirty(cpu, (ram_addr_t)(uintptr_t)genesis_ram_block->host, length);
    }
}

static void genesis_writeback_all(void)
{
    if (!genesis_ram_on || !genesis_ram_block) {
        return;
    }
    genesis_log("ram-dirty", genesis_bitmap_count(genesis_dirty),
                genesis_bitmap_count(genesis_resident));
    for (uint32_t page = 0; page < genesis_page_count; ) {
        if (!genesis_bit(genesis_resident, page) ||
            !genesis_bit(genesis_dirty, page)) {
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
    genesis_reprotect_ram();
    genesis_log("ram-writeback", genesis_commits, genesis_fills);
}

static void genesis_abort_log(const char *why, uint32_t page)
{
    FILE *log = fopen("/genesis-abort.log", "a");
    if (log) {
        fprintf(log, "%s page %u eip %u halted %d fills %lu commits %lu resident %u dirty %u owner %d\n",
                why, page,
                genesis_sample_cpu ? (unsigned)cpu_env(genesis_sample_cpu)->eip : 0,
                genesis_sample_cpu ? genesis_sample_cpu->halted : -1,
                (unsigned long)genesis_fills, (unsigned long)genesis_commits,
                genesis_bitmap_count(genesis_resident),
                genesis_bitmap_count(genesis_dirty),
                genesis_running_owner);
        fclose(log);
    }
}

static void genesis_drop_cache(CPUState *cpu)
{
    CPUState *it;
    bool unlock = !qemu_mutex_iothread_locked();
    genesis_abort_log("drop-start", 0);
    if (unlock) {
        qemu_mutex_lock_iothread();
    }
    genesis_lock_owner = genesis_thread_id();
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
                unsigned off = 0;
                while (off < GENESIS_PAGE && saved[off] == src[off]) {
                    off++;
                }
                genesis_abort_log("ram-verify-failed", page);
                genesis_abort_log("ram-verify-offset", off);
                error_report("Genesis RAM verify failed for page %u", page);
                abort();
            }
        }
        genesis_abort_log("ram-verify-ok", 0);
        memset(genesis_ram_block->host, 0, genesis_ram_block->used_length);
    }
    memset(genesis_resident, 0, (genesis_page_count + 7) / 8);
    memset(genesis_dirty, 0, (genesis_page_count + 7) / 8);
    CPU_FOREACH(it) {
        tlb_flush(it);
    }
    genesis_abort_log("ram-tlb-flush", 0);
    genesis_lock_owner = -1;
    if (unlock) {
        qemu_mutex_unlock_iothread();
    }
    /* tb_flush() from the vCPU thread can wait for that same thread to
     * reach a safe point. TLB flush is sufficient here: later RAM fills
     * repopulate the cache before the next data access. */
    genesis_log("ram-drop", genesis_fills, genesis_commits);
    genesis_abort_log("drop-done", 0);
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

static uint32_t genesis_bitmap_count(uint8_t *map)
{
    uint32_t n = 0;
    if (!map) {
        return 0;
    }
    for (uint32_t page = 0; page < genesis_page_count; page++) {
        n += genesis_bit(map, page) ? 1 : 0;
    }
    return n;
}

static void genesis_on_machine_init_done(Notifier *notifier, void *data)
{
    (void)notifier;
    (void)data;
    genesis_machine_ready = 1;
    genesis_log("machine-init-done", 1, 0);
    genesis_note_serial_where("machine-init-done");
}

static void genesis_sample_cpu_state(void)
{
    CPUState *cpu = genesis_sample_cpu;
    genesis_diag[GD_MACHINE_READY] = (uint32_t)genesis_machine_ready;
    genesis_diag[GD_PHASE] = genesis_phase;
    genesis_diag[GD_WAKEUPS] = genesis_wakeups;
    genesis_diag[GD_RUNNING_OWNER] = (uint32_t)qatomic_read(&genesis_running_owner);
    genesis_diag[GD_VCLK] = (uint32_t)qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL);
    genesis_diag[GD_HCLK] = (uint32_t)qemu_clock_get_ns(QEMU_CLOCK_HOST);
    if (!cpu) {
        return;
    }
    genesis_diag[GD_HALTED] = (uint32_t)cpu->halted;
    genesis_diag[GD_HALTED_LIVE] = (uint32_t)cpu->halted;
    genesis_diag[GD_IRQREQ] = (uint32_t)cpu->interrupt_request;
    genesis_diag[GD_EFLAGS] = (uint32_t)cpu_env(cpu)->eflags;
    genesis_diag[GD_EXCP] = (uint32_t)cpu->exception_index;
    genesis_diag[GD_EXITREQ] = (uint32_t)qatomic_read(&cpu->exit_request);
    genesis_diag[GD_CAN_RUN] = cpu_can_run(cpu) ? 1 : 0;
    genesis_diag[GD_CPU_THREAD] = (uint32_t)cpu->thread_id;
    genesis_diag[GD_LIVE_EIP] = (uint32_t)cpu_env(cpu)->eip;
    if (cpu_env(cpu)) {
        X86CPU *x86 = X86_CPU(cpu);
        if (x86->apic_state) {
            APICCommonState *apic = APIC_COMMON(x86->apic_state);
            genesis_diag[GD_APIC_INIT] = apic->initial_count;
            genesis_diag[GD_APIC_EXPIRY] = (uint32_t)apic->timer_expiry;
            genesis_diag[GD_TIMER_PENDING] = (apic->timer && timer_pending(apic->timer)) ? 1 : 0;
            genesis_diag[GD_TPR] = apic->tpr;
            genesis_diag[GD_APIC_ON] = (apic->spurious_vec & APIC_SV_ENABLE) ? 1 : 0;
            {
                int irr = -1, isr = -1;
                for (int i = 255; i >= 0; i--) {
                    if (irr < 0 && (apic->irr[i >> 5] & (1u << (i & 31)))) {
                        irr = i;
                    }
                    if (isr < 0 && (apic->isr[i >> 5] & (1u << (i & 31)))) {
                        isr = i;
                    }
                }
                genesis_diag[GD_IRR] = (uint32_t)irr;
                genesis_diag[GD_ISR] = (uint32_t)isr;
            }
        }
    }
}

static void genesis_diag_refresh(void)
{
    genesis_sample_cpu_state();
    genesis_diag[GD_MAGIC] = 0x47444941; /* GDIA */
    genesis_diag[GD_OWNER] = (uint32_t)genesis_owner_index;
    genesis_diag[GD_LEASE_HELD] = genesis_slice_left ? 1 : 0;
    genesis_diag[GD_GRANTS] = (uint32_t)genesis_cpu_resp;
    genesis_diag[GD_RAM_REQ] = genesis_ram_req;
    genesis_diag[GD_RAM_RESP] = genesis_ram_resp;
    genesis_diag[GD_CPU_REQ] = genesis_cpu_req;
    genesis_diag[GD_CPU_RESP] = genesis_cpu_resp;
    genesis_diag[GD_WAIT] = genesis_waits;
    genesis_diag[GD_NOTIFY] = genesis_notifies;
    genesis_diag[GD_LOCK_OWNER] = (uint32_t)genesis_lock_owner;
    genesis_diag[GD_TB] = (uint32_t)genesis_tb;
    genesis_diag[GD_EPOCH] = (uint32_t)genesis_epochs;
    genesis_diag[GD_DIRTY] = genesis_bitmap_count(genesis_dirty);
    genesis_diag[GD_RESIDENT] = genesis_bitmap_count(genesis_resident);
    genesis_diag[GD_EXEC_PROVIDER] = (uint32_t)genesis_tls_provider;
    for (int i = 0; i < GENESIS_CPU_PROVIDERS; i++) {
        genesis_diag[GD_PROVIDER_TB0 + i] = (uint32_t)genesis_provider_tb[i];
        genesis_diag[GD_PROVIDER_BEAT0 + i] = (uint32_t)genesis_provider_beat[i];
    }
    genesis_publish_diag(genesis_diag, GD_WORDS);
}

static void genesis_cpu_io(int op, uint8_t *data, int length)
{
    genesis_phase = 5;
    genesis_cpu_req++;
    genesis_waits++;
    genesis_diag[GD_WAIT_THREAD] = genesis_thread_id();
    if (genesis_waiter_thread >= 0 && genesis_waiter_thread == genesis_thread_id()) {
        genesis_diag[GD_CIRCULAR] = 1;
        error_report("Genesis CPU thread waiting on a response it must produce");
        abort();
    }
    if (genesis_cpu_io_js(genesis_cpu_token, op, data, length, GENESIS_TIMEOUT_MS) != 0) {
        error_report("Genesis CPU mailbox failed for op %d", op);
        abort();
    }
    genesis_cpu_resp++;
    genesis_notifies++;
    genesis_diag[GD_WAIT_THREAD] = -1;
}

static void genesis_cpu_checkpoint(CPUState *cpu)
{
    genesis_snap_len = genesis_pack(cpu, genesis_snap);
    genesis_cpu_io(1, genesis_snap, (int)genesis_snap_len);
    genesis_epochs++;
    if (genesis_slice_left == 0) {
        genesis_diag[GD_RELEASES]++;
    }
}

static void genesis_cpu_restore(CPUState *cpu)
{
    if (!genesis_snap_len) {
        genesis_snap_len = genesis_pack(cpu, genesis_snap);
    }
    genesis_cpu_io(2, genesis_snap, (int)genesis_snap_len);
    genesis_unpack(cpu, genesis_snap, genesis_snap_len);
    genesis_log("cpu-restore", genesis_epochs, genesis_tb);
}

void genesis_note_serial(void)
{
    genesis_diag[GD_SERIAL]++;
}

static void *genesis_serial_backend;

void genesis_note_serial_bind(int index, uintptr_t hd, const char *label, uintptr_t chr)
{
    FILE *mirror = fopen("/genesis-serial-mirror.log", "a");
    if (mirror) {
        fprintf(mirror, "bind %d hd %lu label %s chr %lu tid %d\n",
                index, (unsigned long)hd, label ? label : "null",
                (unsigned long)chr, qemu_get_thread_id());
        fclose(mirror);
    }
}

void genesis_note_serial_realize(uintptr_t state, uintptr_t backend, uintptr_t chr)
{
    Chardev *hd = serial_hd(0);
    genesis_serial_backend = (void *)backend;
    FILE *mirror = fopen("/genesis-serial-mirror.log", "a");
    if (mirror) {
        fprintf(mirror, "realize dev %lu be %lu chr %lu hd %lu label %s tid %d\n",
                (unsigned long)state, (unsigned long)backend, (unsigned long)chr,
                (unsigned long)(uintptr_t)hd, hd && hd->label ? hd->label : "null",
                qemu_get_thread_id());
        fclose(mirror);
    }
}

void genesis_note_serial_dev(uintptr_t state, uint8_t byte)
{
    uintptr_t live = 0;
    if (genesis_serial_backend) {
        live = (uintptr_t)*(void **)genesis_serial_backend;
    }
    FILE *mirror = fopen("/genesis-serial-mirror.log", "a");
    if (mirror) {
        fprintf(mirror, "dev %lu byte %u hd %lu live %lu tid %d\n",
                (unsigned long)state, byte,
                (unsigned long)(uintptr_t)serial_hd(0),
                (unsigned long)live, qemu_get_thread_id());
        fclose(mirror);
    }
}

void genesis_note_serial_ptr(uintptr_t ptr)
{
    FILE *mirror = fopen("/genesis-serial-mirror.log", "a");
    if (mirror) {
        fprintf(mirror, "chr %lu\n", (unsigned long)ptr);
        fclose(mirror);
    }
}

void genesis_note_serial_chr(int connected)
{
    genesis_diag[GD_SERIAL] += connected ? 0 : 1000000;
}

void genesis_note_serial_rc(int rc)
{
    FILE *mirror = fopen("/genesis-serial-mirror.log", "a");
    if (mirror) {
        fprintf(mirror, "%d %d\n", rc, errno);
        fclose(mirror);
    }
}

void genesis_after_interrupt(CPUState *cpu)
{
    X86CPU *x86;
    APICCommonState *apic;
    int isr = -1;
    if (!cpu || !genesis_cpu_on || !qemu_cpu_is_self(cpu)) {
        return;
    }
    /* A pending provider transfer must leave the vCPU loop. Clearing the
     * exit request here would keep the old provider inside translation
     * while the replacement waits for exclusive TCG ownership. */
    if (genesis_transfer_pending) {
        return;
    }
    /* A poll kick sets exit_request. If the local timer is already in
     * service, returning to the main loop before the handler runs lets the
     * next poll arrive first and the handler never reaches EOI. */
    if (cpu->interrupt_request & (CPU_INTERRUPT_HARD | CPU_INTERRUPT_HALT)) {
        return;
    }
    x86 = X86_CPU(cpu);
    if (!x86->apic_state) {
        return;
    }
    apic = APIC_COMMON(x86->apic_state);
    for (int i = 255; i >= 0; i--) {
        if (apic->isr[i >> 5] & (1u << (i & 31))) {
            isr = i;
            break;
        }
    }
    if (isr >= 0) {
        qatomic_set(&cpu->exit_request, 0);
        genesis_diag[GD_CLEARED]++;
    }
}

void genesis_note_lookup(CPUState *cpu)
{
    if (!cpu || !genesis_cpu_on) {
        return;
    }
    genesis_diag[GD_LOOKUP]++;
    genesis_diag[GD_LIVE_EIP] = (uint32_t)cpu_env(cpu)->eip;
}

void genesis_note_tb(CPUState *cpu, int missing)
{
    if (!cpu || !genesis_cpu_on) {
        return;
    }
    if (missing) {
        genesis_diag[GD_TBMISS]++;
    } else {
        genesis_diag[GD_TBHIT]++;
    }
}

void genesis_note_gen(CPUState *cpu)
{
    if (!cpu || !genesis_cpu_on) {
        return;
    }
    genesis_diag[GD_GEN]++;
}

void genesis_note_exception(CPUState *cpu)
{
    if (!cpu || !genesis_cpu_on || cpu->exception_index < 0) {
        return;
    }
    genesis_diag[GD_EXCPCOUNT]++;
    genesis_diag[GD_LASTEXCP] = (uint32_t)cpu->exception_index;
    genesis_diag[GD_CR2] = (uint32_t)cpu_env(cpu)->cr[2];
}

void genesis_note_flush(void)
{
    if (!genesis_cpu_on) {
        return;
    }
    genesis_diag[GD_FLUSH]++;
}

void genesis_note_flush_done(void)
{
    if (!genesis_cpu_on) {
        return;
    }
    genesis_diag[GD_FLUSHDONE]++;
}

void genesis_note_exitcheck(CPUState *cpu)
{
    if (!cpu || !genesis_cpu_on) {
        return;
    }
    genesis_diag[GD_EXITREQ] = (uint32_t)qatomic_read(&cpu->exit_request);
    genesis_diag[GD_HALTED] = (uint32_t)cpu->halted;
    genesis_diag[GD_HALTED_LIVE] = (uint32_t)cpu->halted;
    genesis_diag[GD_EXITCHECK]++;
}

void genesis_note_interrupt(CPUState *cpu)
{
    if (!cpu || !genesis_cpu_on) {
        return;
    }
    genesis_phase = 6;
    genesis_diag[GD_ISSELF] = qemu_cpu_is_self(cpu) ? 1 : 0;
    genesis_diag[GD_POLLSELF] = genesis_diag[GD_ISSELF];
    {
        CPUX86State *env = cpu_env(cpu);
        uint8_t gate[16];
        uint64_t entry = env->idt.base + 0xec * 16;
        bool unlock = !qemu_mutex_iothread_locked();
        if (unlock) {
            qemu_mutex_lock_iothread();
        }
        if (cpu_memory_rw_debug(cpu, entry, gate, sizeof(gate), 0) == 0) {
            uint32_t handler = (uint32_t)gate[0] | ((uint32_t)gate[1] << 8) |
                               ((uint32_t)gate[6] << 16) | ((uint32_t)gate[7] << 24);
            genesis_diag[GD_TIMER_HANDLER] = handler;
        }
        if (unlock) {
            qemu_mutex_unlock_iothread();
        }
    }
    if (cpu->interrupt_request & CPU_INTERRUPT_POLL) {
        genesis_diag[GD_POLL]++;
    }
    if (cpu->interrupt_request & CPU_INTERRUPT_HARD) {
        genesis_diag[GD_HARDSEEN]++;
    }
    genesis_diag[GD_IRQMASK] = (uint32_t)cpu->interrupt_request;
    genesis_diag[GD_IRQREQ] = (uint32_t)cpu->interrupt_request;
    genesis_diag[GD_EXITREQ] = (uint32_t)cpu->exit_request;
    genesis_diag[GD_HALTED] = (uint32_t)cpu->halted;
    genesis_diag[GD_HALTED_LIVE] = (uint32_t)cpu->halted;
    if (cpu->interrupt_request) {
        genesis_diag[GD_IRQ]++;
        /* Guest timer interrupts arrive as maskable hardware IRQs. */
        if (cpu->interrupt_request & CPU_INTERRUPT_HARD) {
            genesis_diag[GD_TIMER]++;
        }
    }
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
    } else if (cmd == 5 && cpu) {
        /* Checkpoint at this translation-block boundary, then leave the shared
         * TCG context so the replacement provider can take exclusive ownership.
         * Publish the requested owner here so this provider does not restart
         * before the supervisor observes the command buffer. */
        int owner = genesis_cmd_owner();
        if (owner >= 0 && owner < GENESIS_CPU_PROVIDERS) {
            qatomic_set(&genesis_owner_request, owner);
        }
        genesis_cpu_checkpoint(cpu);
        genesis_slice_left = 0;
        genesis_transfer_pending = true;
        cpu_exit(cpu);
        genesis_log("cpu-transfer", genesis_owner_index, genesis_tb);
    }
}

bool genesis_cpu_transfer_pending(void)
{
    return genesis_transfer_pending;
}

void genesis_cpu_before_tb(CPUState *cpu)
{
    if (!genesis_cpu_active()) {
        return;
    }
    if (genesis_tls_provider < 0) {
        error_report("Genesis guest instructions must execute on a CPU provider thread");
        abort();
    }
    genesis_phase = 1;
    genesis_diag[GD_BEFORE]++;
    genesis_fabric_poll(cpu);
    if (genesis_transfer_pending) {
        return;
    }
    if (genesis_slice_left == 0) {
        uint8_t grant[16] = {0};
        int previous = genesis_owner_index;
        genesis_cpu_io(0, grant, 16);
        genesis_owner_index = (int)ldl_le_p(grant + 4);
        if (genesis_owner_index < 0 || genesis_owner_index >= GENESIS_CPU_PROVIDERS) {
            error_report("Genesis CPU lease owner is invalid");
            abort();
        }
        if (previous != genesis_owner_index && genesis_epochs) {
            genesis_log("cpu-lease-transfer", previous, genesis_owner_index);
        }
        genesis_slice_left = GENESIS_CPU_SLICE;
    }
    if (genesis_owner_index != genesis_tls_provider) {
        /* The fabric owner can move before this provider leaves the vCPU.
         * Drop the unused slice and hand the shared TCG context to the
         * replacement instead of executing under another provider's lease. */
        genesis_slice_left = 0;
        qatomic_set(&genesis_owner_request, genesis_owner_index);
        genesis_transfer_pending = true;
        cpu_exit(cpu);
        genesis_log("cpu-lease-handoff", genesis_tls_provider, genesis_owner_index);
        return;
    }
    genesis_phase = 2;
    genesis_diag[GD_LIVE_EIP] = (uint32_t)cpu_env(cpu)->eip;
}

void genesis_cpu_after_tb(CPUState *cpu)
{
    if (!genesis_cpu_on) {
        return;
    }
    genesis_tb++;
    genesis_phase = 3;
    genesis_diag[GD_EIP] = (uint32_t)cpu_env(cpu)->eip;
    genesis_diag[GD_LIVE_EIP] = genesis_diag[GD_EIP];
    if (genesis_tls_provider >= 0) {
        genesis_provider_tb[genesis_tls_provider]++;
        genesis_provider_beat[genesis_tls_provider]++;
    }
    if (genesis_slice_left) {
        genesis_slice_left--;
    }
    if (genesis_slice_left == 0) {
        genesis_cpu_checkpoint(cpu);
        if ((genesis_epochs & 15) == 0) {
            genesis_log("cpu-progress", genesis_tb, genesis_epochs);
        }
    }
    /* The supervisor publishes diagnostics. The vCPU thread must not enter
     * the browser runtime from the translation-block loop. */
    (void)cpu;
}

static void genesis_exec_sync_init(void)
{
    if (genesis_exec_sync_ready) {
        return;
    }
    qemu_mutex_init(&genesis_exec_lock);
    qemu_cond_init(&genesis_exec_cond);
    genesis_exec_sync_ready = true;
}

static CPUState *genesis_vcpu_cpu;
static uint32_t genesis_exec_generation;

static int genesis_requested_owner(void)
{
    int owner = qatomic_read(&genesis_owner_request);
    if (owner < 0 || owner >= GENESIS_CPU_PROVIDERS) {
        return genesis_owner_index;
    }
    return owner;
}

static void genesis_become_vcpu(CPUState *cpu, int id)
{
    qemu_mutex_lock_iothread();
    qemu_thread_get_self(cpu->thread);
    cpu->thread_id = qemu_get_thread_id();
    cpu->neg.can_do_io = true;
    current_cpu = cpu;
    genesis_diag[GD_ISSELF] = qemu_cpu_is_self(cpu) ? 1 : 0;
    qatomic_set(&genesis_running_owner, id);
    genesis_owner_index = id;
    genesis_transfer_pending = false;
    genesis_exec_generation++;
    qemu_mutex_unlock_iothread();
    genesis_log("cpu-provider-exec", id, genesis_exec_generation);
    {
        FILE *mirror = fopen("/genesis-serial-mirror.log", "a");
        if (mirror) {
            uintptr_t live = genesis_serial_backend ? (uintptr_t)*(void **)genesis_serial_backend : 0;
            fprintf(mirror, "serial_hd0 %lu live %lu tid %d\n",
                    (unsigned long)(uintptr_t)serial_hd(0),
                    (unsigned long)live, qemu_get_thread_id());
            fclose(mirror);
        }
    }
}

static void genesis_bind_tcg(int id)
{
    /* The shared TCG context belongs only to the provider that is executing.
     * tcg_ctx is thread-local, so the replacement provider must bind the same
     * context after the previous owner has released it. Wasm TB instances stay
     * thread-local and are created on demand from the shared TB bytes. */
    qemu_mutex_lock(&genesis_exec_lock);
    if (genesis_tcg_owner >= 0 && genesis_tcg_owner != id) {
        int holder = genesis_tcg_owner;
        qemu_mutex_unlock(&genesis_exec_lock);
        error_report("Genesis TCG context is owned by provider %d, not %d", holder, id);
        abort();
    }
    if (!genesis_tcg_registered) {
        tcg_register_thread();
        genesis_shared_tcg = tcg_ctx;
        genesis_tcg_registered = true;
    } else if (!genesis_shared_tcg) {
        qemu_mutex_unlock(&genesis_exec_lock);
        error_report("Genesis shared TCG context is missing");
        abort();
    } else {
        tcg_ctx = genesis_shared_tcg;
    }
    genesis_tcg_owner = id;
    qemu_mutex_unlock(&genesis_exec_lock);
    genesis_log("cpu-tcg-owner", id, 0);
}

static void genesis_release_tcg(int id)
{
    qemu_mutex_lock(&genesis_exec_lock);
    if (genesis_tcg_owner == id) {
        tcg_ctx = NULL;
        genesis_tcg_owner = -1;
    }
    qemu_mutex_unlock(&genesis_exec_lock);
    genesis_log("cpu-tcg-release", id, 0);
}

static void genesis_run_vcpu(CPUState *cpu, int id)
{
    genesis_bind_tcg(id);
    genesis_become_vcpu(cpu, id);
    /* Wasm TB instances are thread-local. Drop stale TLB entries so this
     * provider refills RAM and instantiates translation blocks on its own
     * core slot instead of using the previous provider's instance. */
    tlb_flush(cpu);
    init_wasm32();
    qatomic_set(&cpu->exit_request, 1);
    qemu_mutex_lock_iothread();
    do {
        if (genesis_cpu_transfer_pending() || genesis_requested_owner() != id) {
            break;
        }
        if (!qemu_cpu_is_self(cpu)) {
            /* APIC timer delivery raises CPU_INTERRUPT_POLL unless the
             * executing thread is cpu->thread. Rebind before guest IRQs. */
            qemu_thread_get_self(cpu->thread);
            cpu->thread_id = qemu_get_thread_id();
            current_cpu = cpu;
        }
        genesis_diag[GD_ISSELF] = qemu_cpu_is_self(cpu) ? 1 : 0;
        if (cpu_can_run(cpu)) {
            int r;
            qemu_mutex_unlock_iothread();
            genesis_phase = 9;
            r = tcg_cpus_exec(cpu);
            genesis_diag[GD_EXEC_RET] = (uint32_t)r;
            if (r == EXCP_HALTED) {
                genesis_phase = 10;
            }
            qemu_mutex_lock_iothread();
            switch (r) {
            case EXCP_DEBUG:
                cpu_handle_guest_debug(cpu);
                break;
            case EXCP_HALTED:
                break;
            case EXCP_ATOMIC:
                qemu_mutex_unlock_iothread();
                cpu_exec_step_atomic(cpu);
                qemu_mutex_lock_iothread();
                break;
            default:
                break;
            }
        }
        qatomic_set_mb(&cpu->exit_request, 0);
        if (genesis_cpu_transfer_pending() || genesis_requested_owner() != id) {
            break;
        }
        genesis_phase = 8;
        qemu_wait_io_event(cpu);
    } while (!cpu->unplug || cpu_can_run(cpu));
    qemu_mutex_unlock_iothread();
}

static void *genesis_provider_main(void *arg)
{
    int id = (int)(intptr_t)arg;
    genesis_tls_provider = id;
    genesis_listen_cmd();
    rcu_register_thread();
    genesis_log("cpu-provider-ready", id, 0);
    for (;;) {
        CPUState *cpu;
        qemu_mutex_lock(&genesis_exec_lock);
        /* Wait until this provider is the requested owner and the previous
         * provider has released both the vCPU and the shared TCG context. */
        while (!genesis_vcpu_cpu || genesis_requested_owner() != id ||
               qatomic_read(&genesis_running_owner) != -1 ||
               genesis_tcg_owner != -1) {
            qemu_cond_wait(&genesis_exec_cond, &genesis_exec_lock);
        }
        cpu = genesis_vcpu_cpu;
        qemu_mutex_unlock(&genesis_exec_lock);
        genesis_run_vcpu(cpu, id);
        genesis_release_tcg(id);
        qemu_mutex_lock(&genesis_exec_lock);
        if (qatomic_read(&genesis_running_owner) == id) {
            qatomic_set(&genesis_running_owner, -1);
        }
        qemu_cond_broadcast(&genesis_exec_cond);
        qemu_mutex_unlock(&genesis_exec_lock);
        if (cpu->unplug) {
            break;
        }
    }
    return NULL;
}

static void genesis_start_providers(void)
{
    if (genesis_providers_started) {
        return;
    }
    genesis_exec_sync_init();
    for (int i = 0; i < GENESIS_CPU_PROVIDERS; i++) {
        char name[16];
        snprintf(name, sizeof(name), "gcpu-%d", i);
        qemu_thread_create(&genesis_provider_threads[i], name, genesis_provider_main,
                           (void *)(intptr_t)i, QEMU_THREAD_JOINABLE);
    }
    genesis_providers_started = true;
}

int genesis_provider_cpus_exec(CPUState *cpu)
{
    /* Fabric execution runs on the provider thread's MTTCG loop. */
    return tcg_cpus_exec(cpu);
}

void genesis_provider_exec_atomic(CPUState *cpu)
{
    cpu_exec_step_atomic(cpu);
}

void genesis_note_wakeup(void)
{
    genesis_fabric_load();
    if (!genesis_cpu_on) {
        return;
    }
    genesis_wakeups++;
    genesis_diag[GD_WAKEUPS] = genesis_wakeups;
}

void genesis_note_local_cpu(CPUState *cpu)
{
    static uint32_t samples;
    FILE *log;
    genesis_fabric_load();
    if (!cpu || genesis_cpu_on) {
        return;
    }
    samples++;
    if ((samples & 255) != 0) {
        return;
    }
    log = fopen("/genesis-local-cpu.log", "a");
    if (!log) {
        return;
    }
    fprintf(log, "halted %d irq %u exit %u eip %u eflags %u canrun %d tid %d vclk %u hclk %u",
            cpu->halted, (unsigned)cpu->interrupt_request,
            (unsigned)qatomic_read(&cpu->exit_request),
            (unsigned)cpu_env(cpu)->eip, (unsigned)cpu_env(cpu)->eflags,
            cpu_can_run(cpu) ? 1 : 0,
            cpu->thread_id,
            (unsigned)qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL),
            (unsigned)qemu_clock_get_ns(QEMU_CLOCK_HOST));
    {
        X86CPU *x86 = X86_CPU(cpu);
        if (x86->apic_state) {
            APICCommonState *apic = APIC_COMMON(x86->apic_state);
            int irr = -1, isr = -1;
            for (int i = 255; i >= 0; i--) {
                if (irr < 0 && (apic->irr[i >> 5] & (1u << (i & 31)))) {
                    irr = i;
                }
                if (isr < 0 && (apic->isr[i >> 5] & (1u << (i & 31)))) {
                    isr = i;
                }
            }
            fprintf(log, " apic_init %u apic_expiry %u pending %d tpr %u irr %d isr %d",
                    apic->initial_count, (unsigned)apic->timer_expiry,
                    (apic->timer && timer_pending(apic->timer)) ? 1 : 0,
                    apic->tpr, irr, isr);
        }
    }
    fputc('\n', log);
    fclose(log);
}

void genesis_cpu_supervise(CPUState *cpu)
{
    int seen = -1;
    genesis_fabric_load();
    if (!genesis_cpu_on) {
        return;
    }
    genesis_sample_cpu = cpu;
    genesis_publish_ctrl();
    while (!cpu->unplug) {
        int owner;
        /* Provider threads call tcg_register_thread(). Start them only after
         * machine initialization finishes and COM1 is bound, so APIC realize
         * cannot race the serial chardev table. */
        if (!genesis_providers_started && genesis_machine_ready && genesis_serial_backend) {
            genesis_note_serial_where("before-providers");
            genesis_start_providers();
            qemu_mutex_lock(&genesis_exec_lock);
            genesis_vcpu_cpu = cpu;
            qemu_cond_broadcast(&genesis_exec_cond);
            qemu_mutex_unlock(&genesis_exec_lock);
        }
        owner = genesis_cmd_owner();
        if (owner < 0 || owner >= GENESIS_CPU_PROVIDERS) {
            owner = genesis_owner_index;
        }
        qatomic_set(&genesis_owner_request, owner);
        if (owner != seen) {
            seen = owner;
            cpu_exit(cpu);
            qemu_cpu_kick(cpu);
            qemu_mutex_lock(&genesis_exec_lock);
            qemu_cond_broadcast(&genesis_exec_cond);
            qemu_mutex_unlock(&genesis_exec_lock);
        }
        g_usleep(10000);
        genesis_supervisor_beats++;
        genesis_diag[GD_SUPERVISOR] = genesis_supervisor_beats;
        genesis_diag_refresh();
    }
}
