/* Genesis provider-backed guest RAM and CPU lease hooks. */
#ifndef GENESIS_FABRIC_H
#define GENESIS_FABRIC_H

#include "exec/hwaddr.h"
#include "exec/ram_addr.h"
#include "hw/core/cpu.h"

#ifdef __EMSCRIPTEN__
void genesis_fabric_load(void);
bool genesis_ram_active(void);
bool genesis_cpu_active(void);
void genesis_ram_register(RAMBlock *block);
void genesis_ram_ensure(RAMBlock *block, ram_addr_t offset, hwaddr len);
void genesis_ram_ensure_ptr(void *host, hwaddr len);
void genesis_ram_note_write(ram_addr_t addr, hwaddr len);
void genesis_fabric_poll(CPUState *cpu);
void genesis_cpu_before_tb(CPUState *cpu);
void genesis_cpu_after_tb(CPUState *cpu);
bool genesis_cpu_transfer_pending(void);
void genesis_note_interrupt(CPUState *cpu);
void genesis_after_interrupt(CPUState *cpu);
void genesis_note_lookup(CPUState *cpu);
void genesis_note_tb(CPUState *cpu, int missing);
void genesis_note_gen(CPUState *cpu);
void genesis_note_exception(CPUState *cpu);
void genesis_note_flush(void);
void genesis_note_flush_done(void);
void genesis_note_exitcheck(CPUState *cpu);
int genesis_provider_cpus_exec(CPUState *cpu);
void genesis_provider_exec_atomic(CPUState *cpu);
void genesis_cpu_supervise(CPUState *cpu);
void genesis_note_wakeup(void);
void genesis_note_local_cpu(CPUState *cpu);
void genesis_note_serial(void);
void genesis_note_serial_rc(int rc);
void genesis_note_serial_chr(int connected);
void genesis_note_serial_ptr(uintptr_t ptr);
void genesis_note_serial_dev(uintptr_t state, uint8_t byte);
void genesis_note_serial_realize(uintptr_t state, uintptr_t backend, uintptr_t chr);
void genesis_note_serial_bind(int index, uintptr_t hd, const char *label, uintptr_t chr);
void genesis_note_serial_where(const char *where);
void genesis_note_serial_ram_ptr(void *ptr, unsigned long addr);
void genesis_note_apic_id(unsigned long id, void *table);
void genesis_note_serial_slots(const char *where);
#else
static inline void genesis_fabric_load(void) {}
static inline bool genesis_ram_active(void) { return false; }
static inline bool genesis_cpu_active(void) { return false; }
static inline void genesis_ram_register(RAMBlock *block) { (void)block; }
static inline void genesis_ram_ensure(RAMBlock *block, ram_addr_t offset, hwaddr len)
{ (void)block; (void)offset; (void)len; }
static inline void genesis_ram_ensure_ptr(void *host, hwaddr len)
{ (void)host; (void)len; }
static inline void genesis_ram_note_write(ram_addr_t addr, hwaddr len)
{ (void)addr; (void)len; }
static inline void genesis_fabric_poll(CPUState *cpu) { (void)cpu; }
static inline void genesis_cpu_before_tb(CPUState *cpu) { (void)cpu; }
static inline void genesis_cpu_after_tb(CPUState *cpu) { (void)cpu; }
static inline bool genesis_cpu_transfer_pending(void) { return false; }
static inline void genesis_note_interrupt(CPUState *cpu) { (void)cpu; }
static inline void genesis_after_interrupt(CPUState *cpu) { (void)cpu; }
static inline void genesis_note_lookup(CPUState *cpu) { (void)cpu; }
static inline void genesis_note_tb(CPUState *cpu, int missing) { (void)cpu; (void)missing; }
static inline void genesis_note_gen(CPUState *cpu) { (void)cpu; }
static inline void genesis_note_exception(CPUState *cpu) { (void)cpu; }
static inline void genesis_note_flush(void) {}
static inline void genesis_note_flush_done(void) {}
static inline void genesis_note_exitcheck(CPUState *cpu) { (void)cpu; }
static inline int genesis_provider_cpus_exec(CPUState *cpu) { (void)cpu; return 0; }
static inline void genesis_provider_exec_atomic(CPUState *cpu) { (void)cpu; }
static inline void genesis_cpu_supervise(CPUState *cpu) { (void)cpu; }
static inline void genesis_note_wakeup(void) {}
static inline void genesis_note_local_cpu(CPUState *cpu) { (void)cpu; }
static inline void genesis_note_serial(void) {}
static inline void genesis_note_serial_rc(int rc) { (void)rc; }
static inline void genesis_note_serial_chr(int connected) { (void)connected; }
static inline void genesis_note_serial_ptr(uintptr_t ptr) { (void)ptr; }
static inline void genesis_note_serial_dev(uintptr_t state, uint8_t byte) { (void)state; (void)byte; }
static inline void genesis_note_serial_realize(uintptr_t state, uintptr_t backend, uintptr_t chr)
{ (void)state; (void)backend; (void)chr; }
static inline void genesis_note_serial_bind(int index, uintptr_t hd, const char *label, uintptr_t chr)
{ (void)index; (void)hd; (void)label; (void)chr; }
static inline void genesis_note_serial_where(const char *where) { (void)where; }
static inline void genesis_note_serial_ram_ptr(void *ptr, unsigned long addr) { (void)ptr; (void)addr; }
static inline void genesis_note_apic_id(unsigned long id, void *table) { (void)id; (void)table; }
static inline void genesis_note_serial_slots(const char *where) { (void)where; }
#endif

#endif
