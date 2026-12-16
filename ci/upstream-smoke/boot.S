/* Minimal original x86 real-mode probe for an upstream QEMU smoke test. */
.code16
.section .text
.global _start
_start:
    cli
    xorw %ax,%ax
    movw %ax,%ds
    cld
    movw $message,%si
    movw $0x00e9,%dx
next:
    lodsb
    testb %al,%al
    jz stop
    outb %al,%dx
    jmp next
stop:
    hlt
    jmp stop
message:
    .asciz "UPSTREAM_QEMU_X86_BOOT_OK\n"
.org 510
.word 0xaa55
.org 2048
