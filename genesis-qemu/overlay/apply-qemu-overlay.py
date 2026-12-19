#!/usr/bin/env python3
"""Apply the candidate driver onto the supplied QEMU source archive's extracted root."""
from pathlib import Path
import sys, shutil
root=Path(sys.argv[1]).resolve()
if (root/'VERSION').read_text().strip()!='8.2.0':
    raise SystemExit('This overlay targets the received QEMU 8.2.0 fork only.')
iso_source=Path(__file__).resolve().parent/'genesis-iso.c'
disk_source=Path(__file__).resolve().parents[2]/'genesis-storage/qemu/genesis-disk.c'
fabric_source=Path(__file__).resolve().parent/'genesis-fabric.c'
fabric_header=Path(__file__).resolve().parent/'genesis-fabric.h'
meson=root/'block/meson.build'
contents=meson.read_text()
fragment="\n# Genesis V145 ISO protocol: Emscripten builds only.\nif cc.get_define('__EMSCRIPTEN__') != ''\n  block_ss.add(files('genesis-iso.c'))\nendif\n"
if fragment not in contents:
    if "'genesis-iso.c'" in contents:
        raise SystemExit('Unexpected prior Genesis patch; refusing overwrite.')
    meson.write_text(contents+fragment)
shutil.copyfile(iso_source,root/'block/genesis-iso.c')
disk_fragment="\n# Genesis writable disk protocol: Emscripten builds only.\nif cc.get_define('__EMSCRIPTEN__') != ''\n  block_ss.add(files('genesis-disk.c'))\nendif\n"
contents=meson.read_text()
if disk_fragment not in contents:
    if "'genesis-disk.c'" in contents:
        raise SystemExit('Unexpected prior Genesis writable patch; refusing overwrite.')
    meson.write_text(contents+disk_fragment)
shutil.copyfile(disk_source,root/'block/genesis-disk.c')
print('Genesis ISO and writable disk sources installed:',root)

# Supply the browser harness with the exact PC RAM span, never an arbitrary
# heap search. Only the writable lab uses the span for paging.
pc=root/'hw/i386/pc.c'
source=pc.read_text()
anchor='    memory_region_init_alias(ram_below_4g, NULL, "ram-below-4g", machine->ram,'
if 'genesis-ram-span' not in source:
    if source.count(anchor)!=1: raise SystemExit('Unexpected PC memory setup')
    source=source.replace('void pc_memory_init(PCMachineState *pcms,',
        '#ifdef __EMSCRIPTEN__\n#include <emscripten.h>\n#endif\nvoid pc_memory_init(PCMachineState *pcms,')
    source=source.replace(anchor,'''#ifdef __EMSCRIPTEN__
    if (machine->ram_size == 256 * MiB) {
        EM_ASM({
            if (typeof window === 'undefined') {
                const msg = {};
                msg.cmd = 'genesis-ram-span';
                msg.base = $0 >>> 0;
                msg.size = $1 >>> 0;
                msg.buffer = HEAPU8.buffer;
                globalThis.postMessage(msg);
            }
        }, memory_region_get_ram_ptr(machine->ram), (uint32_t)machine->ram_size);
    }
#endif
'''+anchor)
    pc.write_text(source)

# Provider-backed guest physical RAM and CPU leases. Disabled unless the
# browser writes /genesis-fabric.cfg, which keeps the storage baseline intact.
system_meson=root/'system/meson.build'
system_contents=system_meson.read_text()
fabric_fragment="\n# Genesis guest RAM/CPU fabric: Emscripten builds only.\nif cc.get_define('__EMSCRIPTEN__') != ''\n  specific_ss.add(files('genesis-fabric.c'))\nendif\n"
old_fabric_fragment="\n# Genesis guest RAM/CPU fabric: Emscripten builds only.\nif cc.get_define('__EMSCRIPTEN__') != ''\n  system_ss.add(files('genesis-fabric.c'))\nendif\n"
if old_fabric_fragment in system_contents:
    system_contents=system_contents.replace(old_fabric_fragment, fabric_fragment)
    system_meson.write_text(system_contents)
elif fabric_fragment not in system_contents:
    if "'genesis-fabric.c'" in system_contents:
        raise SystemExit('Unexpected prior Genesis fabric patch; refusing overwrite.')
    system_meson.write_text(system_contents+fabric_fragment)
shutil.copyfile(fabric_source, root/'system/genesis-fabric.c')
shutil.copyfile(fabric_header, root/'include/genesis-fabric.h')
shutil.copyfile(Path(__file__).resolve().parent/'genesis-serial.h', root/'include/genesis-serial.h')

physmem=root/'system/physmem.c'
phys=physmem.read_text()
if 'genesis_ram_ensure' not in phys:
    if '#include "exec/ram_addr.h"' not in phys and '#include "exec/ramblock.h"' not in phys:
        # physmem already includes ram headers through other includes.
        pass
    if 'genesis-fabric.h' not in phys:
        phys=phys.replace('#include "qemu/osdep.h"\n',
                          '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
    old_map='''    if (xen_enabled() && block->host == NULL) {
        /* We need to check if the requested address is in the RAM
         * because we don't want to map the entire memory in QEMU.
         * In that case just map until the end of the page.
         */
        if (block->offset == 0) {
            return xen_map_cache(addr, 0, 0, false);
        }

        block->host = xen_map_cache(block->offset, block->max_length, 1, false);
    }
    return ramblock_ptr(block, addr);
}'''
    new_map='''    if (xen_enabled() && block->host == NULL) {
        /* We need to check if the requested address is in the RAM
         * because we don't want to map the entire memory in QEMU.
         * In that case just map until the end of the page.
         */
        if (block->offset == 0) {
            return xen_map_cache(addr, 0, 0, false);
        }

        block->host = xen_map_cache(block->offset, block->max_length, 1, false);
    }
    genesis_ram_ensure(block, addr, TARGET_PAGE_SIZE);
    return ramblock_ptr(block, addr);
}'''
    if phys.count(old_map)!=1:
        raise SystemExit('Unexpected qemu_map_ram_ptr body')
    phys=phys.replace(old_map, new_map, 1)
    old_len='''    if (xen_enabled() && block->host == NULL) {
        /* We need to check if the requested address is in the RAM
         * because we don't want to map the entire memory in QEMU.
         * In that case just map the requested area.
         */
        if (block->offset == 0) {
            return xen_map_cache(addr, *size, lock, lock);
        }

        block->host = xen_map_cache(block->offset, block->max_length, 1, lock);
    }

    return ramblock_ptr(block, addr);
}'''
    new_len='''    if (xen_enabled() && block->host == NULL) {
        /* We need to check if the requested address is in the RAM
         * because we don't want to map the entire memory in QEMU.
         * In that case just map the requested area.
         */
        if (block->offset == 0) {
            return xen_map_cache(addr, *size, lock, lock);
        }

        block->host = xen_map_cache(block->offset, block->max_length, 1, lock);
    }

    genesis_ram_ensure(block, addr, *size);
    return ramblock_ptr(block, addr);
}'''
    if phys.count(old_len)!=1:
        raise SystemExit('Unexpected qemu_ram_ptr_length body')
    phys=phys.replace(old_len, new_len, 1)
    physmem.write_text(phys)

cputlb=root/'accel/tcg/cputlb.c'
tlb=cputlb.read_text()
if 'genesis_ram_ensure' not in tlb:
    if 'genesis-fabric.h' not in tlb:
        tlb=tlb.replace('#include "qemu/osdep.h"\n',
                        '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
    old_tlb='''    if (is_ram || is_romd) {
        /* RAM and ROMD both have associated host memory. */
        addend = (uintptr_t)memory_region_get_ram_ptr(section->mr) + xlat;
    } else {'''
    new_tlb='''    if (is_ram || is_romd) {
        /* RAM and ROMD both have associated host memory. */
        addend = (uintptr_t)memory_region_get_ram_ptr(section->mr) + xlat;
        if (is_ram) {
            /* Large guest pages must be fully resident before the TLB
             * fast path can touch any byte in the mapping. Aliases do
             * not carry ram_block, so resolve through the host pointer. */
            genesis_ram_ensure_ptr((void *)(uintptr_t)addend, sz);
        }
    } else {'''
    if tlb.count(old_tlb)!=1:
        raise SystemExit('Unexpected TLB RAM map site')
    cputlb.write_text(tlb.replace(old_tlb, new_tlb, 1))

cpu_exec=root/'accel/tcg/cpu-exec.c'
exe=cpu_exec.read_text()
if 'genesis_cpu_before_tb' not in exe:
    if 'genesis-fabric.h' not in exe:
        exe=exe.replace('#include "qemu/osdep.h"\n',
                        '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
    old_loop='''    trace_exec_tb(tb, pc);
    tb = cpu_tb_exec(cpu, tb, tb_exit);'''
    new_loop='''    trace_exec_tb(tb, pc);
    genesis_cpu_before_tb(cpu);
    tb = cpu_tb_exec(cpu, tb, tb_exit);
    genesis_cpu_after_tb(cpu);'''
    if exe.count(old_loop)!=1:
        raise SystemExit('Unexpected cpu_loop_exec_tb site')
    exe=exe.replace(old_loop, new_loop, 1)
    old_atomic='''        cpu_exec_enter(cpu);
        /* execute the generated code */
        trace_exec_tb(tb, pc);
        cpu_tb_exec(cpu, tb, &tb_exit);
        cpu_exec_exit(cpu);'''
    new_atomic='''        cpu_exec_enter(cpu);
        /* execute the generated code */
        trace_exec_tb(tb, pc);
        genesis_cpu_before_tb(cpu);
        cpu_tb_exec(cpu, tb, &tb_exit);
        genesis_cpu_after_tb(cpu);
        cpu_exec_exit(cpu);'''
    if exe.count(old_atomic)!=1:
        raise SystemExit('Unexpected atomic TB exec site')
    cpu_exec.write_text(exe.replace(old_atomic, new_atomic, 1))

pc_source=(root/'hw/i386/pc.c').read_text()
if 'genesis_ram_register' not in pc_source:
    if 'genesis-fabric.h' not in pc_source:
        pc_source=pc_source.replace('#include "qemu/osdep.h"\n',
                                    '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
    needle='    memory_region_init_alias(ram_below_4g, NULL, "ram-below-4g", machine->ram,'
    if pc_source.count(needle)!=1:
        raise SystemExit('Unexpected PC RAM registration site')
    pc_source=pc_source.replace(needle,
        '    genesis_ram_register(machine->ram->ram_block);\n'+needle, 1)
    (root/'hw/i386/pc.c').write_text(pc_source)
mttcg=root/'accel/tcg/tcg-accel-ops-mttcg.c'
mt=mttcg.read_text()
if 'genesis_cpu_supervise' not in mt and 'genesis_provider_cpus_exec' in mt:
    mt=mt.replace(
        '            r = genesis_cpu_active() ? genesis_provider_cpus_exec(cpu) : tcg_cpus_exec(cpu);',
        '            r = tcg_cpus_exec(cpu);')
    mt=mt.replace(
        '''                if (genesis_cpu_active()) genesis_provider_exec_atomic(cpu);
                else cpu_exec_step_atomic(cpu);''',
        '                cpu_exec_step_atomic(cpu);')
    old_loop='''    do {
        if (cpu_can_run(cpu)) {'''
    new_loop='''    if (genesis_cpu_active()) {
        qemu_mutex_unlock_iothread();
        genesis_cpu_supervise(cpu);
        qemu_mutex_lock_iothread();
    }

    do {
        if (cpu_can_run(cpu)) {'''
    if mt.count(old_loop)!=1:
        raise SystemExit('Unexpected MTTCG loop site for provider supervision')
    mttcg.write_text(mt.replace(old_loop, new_loop, 1))
    mt=mttcg.read_text()
if 'genesis_cpu_supervise' not in mt:
    if 'genesis-fabric.h' not in mt:
        mt=mt.replace('#include "qemu/osdep.h"\n',
                      '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
    old_loop='''    do {
        if (cpu_can_run(cpu)) {'''
    new_loop='''    if (genesis_cpu_active()) {
        qemu_mutex_unlock_iothread();
        genesis_cpu_supervise(cpu);
        qemu_mutex_lock_iothread();
    }

    do {
        if (cpu_can_run(cpu)) {'''
    if mt.count(old_loop)!=1:
        raise SystemExit('Unexpected MTTCG loop site for provider supervision')
    mttcg.write_text(mt.replace(old_loop, new_loop, 1))

irq_exec=cpu_exec.read_text()
if 'genesis_note_interrupt' not in irq_exec:
    old_irq='''    if (unlikely(qatomic_read(&cpu->interrupt_request))) {
        int interrupt_request;
        qemu_mutex_lock_iothread();'''
    new_irq='''    if (unlikely(qatomic_read(&cpu->interrupt_request))) {
        int interrupt_request;
        genesis_note_interrupt(cpu);
        qemu_mutex_lock_iothread();'''
    if irq_exec.count(old_irq)!=1:
        raise SystemExit('Unexpected interrupt delivery site')
    cpu_exec.write_text(irq_exec.replace(old_irq, new_irq, 1))

exit_exec=cpu_exec.read_text()
if 'genesis_note_exitcheck' not in exit_exec:
    old_exit='''    /* Finally, check if we need to exit to the main loop.  */
    if (unlikely(qatomic_read(&cpu->exit_request))'''
    new_exit='''    /* Finally, check if we need to exit to the main loop.  */
    genesis_note_exitcheck(cpu);
    if (unlikely(qatomic_read(&cpu->exit_request))'''
    if exit_exec.count(old_exit)!=1:
        raise SystemExit('Unexpected exit-request site')
    cpu_exec.write_text(exit_exec.replace(old_exit, new_exit, 1))
mt=mttcg.read_text()
if 'if (!genesis_cpu_active())' not in mt:
    old_init='    init_wasm32();\n'
    if mt.count(old_init)!=1:
        raise SystemExit('Unexpected wasm32 init site')
    mttcg.write_text(mt.replace(old_init,
        '    if (!genesis_cpu_active()) {\n        init_wasm32();\n    }\n', 1))
serial=root/'hw/char/serial.c'
serial_src=serial.read_text()
serial_src=serial_src.replace('#include "genesis-fabric.h"\n', '')
serial_src=serial_src.replace('#ifdef __EMSCRIPTEN__\nextern void genesis_note_serial(void);\n#endif\n', '')
serial_src=serial_src.replace('#ifdef __EMSCRIPTEN__\nextern void genesis_note_serial(void);\nextern void genesis_note_serial_rc(int rc);\nextern void genesis_note_serial_chr(int connected);\nextern void genesis_note_serial_ptr(unsigned long ptr);\n#endif\n', '')
if '#include "genesis-serial.h"' not in serial_src:
    serial_src=serial_src.replace('#include "qemu/osdep.h"\n',
                                  '#include "qemu/osdep.h"\n#include "genesis-serial.h"\n', 1)
old_serial='            int rc = qemu_chr_fe_write(&s->chr, &s->tsr, 1);'
new_serial='''            genesis_note_serial();
            int rc = qemu_chr_fe_write(&s->chr, &s->tsr, 1);
            genesis_note_serial_rc(rc);
            genesis_note_serial_chr(s->chr.chr != NULL);
            genesis_note_serial_ptr((uintptr_t)s->chr.chr);'''
if 'genesis_note_serial_ptr' not in serial_src:
    if serial_src.count(old_serial)!=1:
        raise SystemExit('Unexpected serial transmit site')
    serial_src=serial_src.replace(old_serial, new_serial, 1)
serial.write_text(serial_src)
print('Genesis RAM/CPU fabric hooks installed:', root)
