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
#else
static inline void genesis_note_serial(void) {}
static inline void genesis_note_serial_rc(int rc) { (void)rc; }
static inline void genesis_note_serial_chr(int connected) { (void)connected; }
static inline void genesis_note_serial_ptr(uintptr_t ptr) { (void)ptr; }
#endif

#endif
