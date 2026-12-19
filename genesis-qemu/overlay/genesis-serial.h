/* Serial diagnostics callable from hw/char/serial.c.
 * This header must not include target CPU headers: serial.c is built
 * into libcommon, where cpu.h is unavailable.
 */
#ifndef GENESIS_SERIAL_H
#define GENESIS_SERIAL_H

#include <stdint.h>

#ifdef __EMSCRIPTEN__
void genesis_note_serial(void);
void genesis_note_serial_rc(int rc);
void genesis_note_serial_chr(int connected);
void genesis_note_serial_ptr(uintptr_t ptr);
void genesis_note_serial_dev(uintptr_t state, uint8_t byte);
void genesis_note_serial_realize(uintptr_t state, uintptr_t backend, uintptr_t chr);
void genesis_note_serial_bind(int index, uintptr_t hd, const char *label, uintptr_t chr);
void genesis_note_serial_where(const char *where);
#else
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
#endif

#endif
