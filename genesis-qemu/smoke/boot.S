/* El Torito no-emulation image: actual x86 instructions emit a proof marker. */
.code16
.section .text
.global _start
_start:
    cli
    xorw %ax,%ax
    movw %ax,%ds
    cld
    movw $marker,%si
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
marker:
    .asciz "GENESIS_V146_BOOTED\n"
.org 510
.word 0xaa55
.org 2048
