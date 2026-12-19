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
void genesis_fabric_poll(CPUState *cpu);
void genesis_cpu_before_tb(CPUState *cpu);
void genesis_cpu_after_tb(CPUState *cpu);
void genesis_note_interrupt(CPUState *cpu);
void genesis_note_exitcheck(CPUState *cpu);
int genesis_provider_cpus_exec(CPUState *cpu);
void genesis_provider_exec_atomic(CPUState *cpu);
void genesis_cpu_supervise(CPUState *cpu);
void genesis_note_serial(void);
void genesis_note_serial_rc(int rc);
void genesis_note_serial_chr(int connected);
void genesis_note_serial_ptr(uintptr_t ptr);
#else
static inline void genesis_fabric_load(void) {}
static inline bool genesis_ram_active(void) { return false; }
static inline bool genesis_cpu_active(void) { return false; }
static inline void genesis_ram_register(RAMBlock *block) { (void)block; }
static inline void genesis_ram_ensure(RAMBlock *block, ram_addr_t offset, hwaddr len)
{ (void)block; (void)offset; (void)len; }
static inline void genesis_ram_ensure_ptr(void *host, hwaddr len)
{ (void)host; (void)len; }
static inline void genesis_fabric_poll(CPUState *cpu) { (void)cpu; }
static inline void genesis_cpu_before_tb(CPUState *cpu) { (void)cpu; }
static inline void genesis_cpu_after_tb(CPUState *cpu) { (void)cpu; }
static inline void genesis_note_interrupt(CPUState *cpu) { (void)cpu; }
static inline void genesis_note_exitcheck(CPUState *cpu) { (void)cpu; }
static inline int genesis_provider_cpus_exec(CPUState *cpu) { (void)cpu; return 0; }
static inline void genesis_provider_exec_atomic(CPUState *cpu) { (void)cpu; }
static inline void genesis_cpu_supervise(CPUState *cpu) { (void)cpu; }
static inline void genesis_note_serial(void) {}
static inline void genesis_note_serial_rc(int rc) { (void)rc; }
static inline void genesis_note_serial_chr(int connected) { (void)connected; }
static inline void genesis_note_serial_ptr(uintptr_t ptr) { (void)ptr; }
#endif

#endif
