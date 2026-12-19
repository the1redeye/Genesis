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
if 'genesis_note_serial_ram_ptr' not in phys and 'genesis_ram_ensure(block, addr, TARGET_PAGE_SIZE);' in phys:
    phys=phys.replace(
        '    genesis_ram_ensure(block, addr, TARGET_PAGE_SIZE);\n    return ramblock_ptr(block, addr);',
        '    genesis_ram_ensure(block, addr, TARGET_PAGE_SIZE);\n    {\n        void *genesis_ptr = ramblock_ptr(block, addr);\n        genesis_note_serial_ram_ptr(genesis_ptr, (unsigned long)addr);\n        return genesis_ptr;\n    }',
        1)
    physmem.write_text(phys)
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
    {
        void *genesis_ptr = ramblock_ptr(block, addr);
        genesis_note_serial_ram_ptr(genesis_ptr, (unsigned long)addr);
        return genesis_ptr;
    }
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
    tlb=cputlb.read_text()
if 'genesis_ram_note_write' not in tlb:
    if 'genesis-fabric.h' not in tlb:
        tlb=tlb.replace('#include "qemu/osdep.h"\n',
                        '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
    old_notdirty='''    ram_addr_t ram_addr = mem_vaddr + full->xlat_section;

    trace_memory_notdirty_write_access(mem_vaddr, ram_addr, size);'''
    new_notdirty='''    ram_addr_t ram_addr = mem_vaddr + full->xlat_section;

    genesis_ram_note_write(ram_addr, size);
    trace_memory_notdirty_write_access(mem_vaddr, ram_addr, size);'''
    if tlb.count(old_notdirty)!=1:
        raise SystemExit('Unexpected notdirty write site')
    cputlb.write_text(tlb.replace(old_notdirty, new_notdirty, 1))

phys=physmem.read_text()
if 'genesis_ram_note_write' not in phys:
    if 'genesis-fabric.h' not in phys:
        phys=phys.replace('#include "qemu/osdep.h"\n',
                          '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
    old_dirty='''    uint8_t dirty_log_mask = memory_region_get_dirty_log_mask(mr);
    addr += memory_region_get_ram_addr(mr);'''
    new_dirty='''    uint8_t dirty_log_mask = memory_region_get_dirty_log_mask(mr);
    addr += memory_region_get_ram_addr(mr);
    genesis_ram_note_write(addr, length);'''
    if phys.count(old_dirty)!=1:
        raise SystemExit('Unexpected DMA dirty site')
    physmem.write_text(phys.replace(old_dirty, new_dirty, 1))

cpu_exec=root/'accel/tcg/cpu-exec.c'
exe=cpu_exec.read_text()
if 'genesis_cpu_before_tb' not in exe or 'cpu_exit(cpu);\n        *tb_exit = TB_EXIT_REQUESTED;' not in exe:
    if 'genesis-fabric.h' not in exe:
        exe=exe.replace('#include "qemu/osdep.h"\n',
                        '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
    old_loop='''    trace_exec_tb(tb, pc);
    tb = cpu_tb_exec(cpu, tb, tb_exit);'''
    new_loop='''    trace_exec_tb(tb, pc);
    genesis_cpu_before_tb(cpu);
    if (genesis_cpu_transfer_pending()) {
        cpu_exit(cpu);
        *tb_exit = TB_EXIT_REQUESTED;
        return;
    }
    tb = cpu_tb_exec(cpu, tb, tb_exit);
    genesis_cpu_after_tb(cpu);'''
    prior_loop='''    trace_exec_tb(tb, pc);
    genesis_cpu_before_tb(cpu);
    tb = cpu_tb_exec(cpu, tb, tb_exit);
    genesis_cpu_after_tb(cpu);'''
    stale_loop='''    trace_exec_tb(tb, pc);
    genesis_cpu_before_tb(cpu);
    if (genesis_cpu_transfer_pending()) {
        *tb_exit = TB_EXIT_REQUESTED;
        return;
    }
    tb = cpu_tb_exec(cpu, tb, tb_exit);
    genesis_cpu_after_tb(cpu);'''
    if exe.count(new_loop)!=1:
        if exe.count(stale_loop)==1:
            exe=exe.replace(stale_loop, new_loop, 1)
        elif exe.count(prior_loop)==1:
            exe=exe.replace(prior_loop, new_loop, 1)
        elif exe.count(old_loop)==1:
            exe=exe.replace(old_loop, new_loop, 1)
        else:
            raise SystemExit('Unexpected cpu_loop_exec_tb site')
    old_atomic='''        cpu_exec_enter(cpu);
        /* execute the generated code */
        trace_exec_tb(tb, pc);
        cpu_tb_exec(cpu, tb, &tb_exit);
        cpu_exec_exit(cpu);'''
    new_atomic='''        cpu_exec_enter(cpu);
        /* execute the generated code */
        trace_exec_tb(tb, pc);
        genesis_cpu_before_tb(cpu);
        if (genesis_cpu_transfer_pending()) {
            cpu_exit(cpu);
        } else {
            cpu_tb_exec(cpu, tb, &tb_exit);
            genesis_cpu_after_tb(cpu);
        }
        cpu_exec_exit(cpu);'''
    prior_atomic='''        cpu_exec_enter(cpu);
        /* execute the generated code */
        trace_exec_tb(tb, pc);
        genesis_cpu_before_tb(cpu);
        cpu_tb_exec(cpu, tb, &tb_exit);
        genesis_cpu_after_tb(cpu);
        cpu_exec_exit(cpu);'''
    stale_atomic='''        cpu_exec_enter(cpu);
        /* execute the generated code */
        trace_exec_tb(tb, pc);
        genesis_cpu_before_tb(cpu);
        if (!genesis_cpu_transfer_pending()) {
            cpu_tb_exec(cpu, tb, &tb_exit);
            genesis_cpu_after_tb(cpu);
        }
        cpu_exec_exit(cpu);'''
    if exe.count(new_atomic)!=1:
        if exe.count(stale_atomic)==1:
            exe=exe.replace(stale_atomic, new_atomic, 1)
        elif exe.count(prior_atomic)==1:
            exe=exe.replace(prior_atomic, new_atomic, 1)
        elif exe.count(old_atomic)==1:
            exe=exe.replace(old_atomic, new_atomic, 1)
        else:
            raise SystemExit('Unexpected atomic TB exec site')
    cpu_exec.write_text(exe)

pc_source=(root/'hw/i386/pc.c').read_text()
pc_changed=False
if 'genesis-fabric.h' not in pc_source:
    pc_source=pc_source.replace('#include "qemu/osdep.h"\n',
                                '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
    pc_changed=True
if 'genesis_ram_register' not in pc_source:
    needle='    memory_region_init_alias(ram_below_4g, NULL, "ram-below-4g", machine->ram,'
    if pc_source.count(needle)!=1:
        raise SystemExit('Unexpected PC RAM registration site')
    pc_source=pc_source.replace(needle,
        '    genesis_ram_register(machine->ram->ram_block);\n    genesis_note_serial_where("after-ram-register");\n'+needle, 1)
    pc_changed=True
if 'genesis_note_serial_where("superio")' not in pc_source:
    if pc_source.count('    serial_hds_isa_init(isa_bus, 0, MAX_ISA_SERIAL_PORTS);')!=1:
        raise SystemExit('Unexpected PC serial init site')
    pc_source=pc_source.replace(
        '    serial_hds_isa_init(isa_bus, 0, MAX_ISA_SERIAL_PORTS);',
        '    genesis_note_serial_where("superio");\n    serial_hds_isa_init(isa_bus, 0, MAX_ISA_SERIAL_PORTS);',
        1)
    pc_changed=True
if 'genesis_note_serial_where("pc-memory")' not in pc_source:
    enter='''void pc_memory_init(PCMachineState *pcms,
                    MemoryRegion *system_memory,
                    MemoryRegion *rom_memory,
                    uint64_t pci_hole64_size)
{
'''
    if pc_source.count(enter)!=1:
        raise SystemExit('Unexpected pc_memory_init entry')
    pc_source=pc_source.replace(enter, enter+'    genesis_note_serial_where("pc-memory");\n', 1)
    pc_changed=True
if 'genesis_note_serial_where("after-ram-register")' not in pc_source:
    reg='    genesis_ram_register(machine->ram->ram_block);\n'
    if pc_source.count(reg)!=1:
        raise SystemExit('Unexpected PC RAM register call')
    pc_source=pc_source.replace(reg, reg+'    genesis_note_serial_where("after-ram-register");\n', 1)
    pc_changed=True
if 'genesis_note_serial_where("after-firmware")' not in pc_source:
    fw='    pc_system_firmware_init(pcms, rom_memory);\n'
    if pc_source.count(fw)!=1:
        raise SystemExit('Unexpected PC firmware init site')
    pc_source=pc_source.replace(fw, fw+'    genesis_note_serial_where("after-firmware");\n', 1)
    pc_changed=True
if 'genesis_note_serial_where("basic")' not in pc_source:
    basic='''    MemoryRegion *ioportF0_io = g_new(MemoryRegion, 1);
    X86MachineState *x86ms = X86_MACHINE(pcms);
'''
    if pc_source.count(basic)!=1:
        raise SystemExit('Unexpected PC basic device init site')
    pc_source=pc_source.replace(
        basic,
        basic+'    genesis_note_serial_where("basic");\n',
        1)
    pc_changed=True
if 'genesis_note_serial_where("before-superio-call")' not in pc_source:
    marker='    /* Super I/O */\n'
    if pc_source.count(marker)!=1:
        raise SystemExit('Unexpected PC superio marker')
    pc_source=pc_source.replace(marker, '    genesis_note_serial_where("before-superio-call");\n'+marker, 1)
    pc_changed=True
if pc_changed:
    (root/'hw/i386/pc.c').write_text(pc_source)
x86=root/'hw/i386/x86.c'
x86_src=x86.read_text()
x86_changed=False
if 'genesis-fabric.h' not in x86_src:
    x86_src=x86_src.replace('#include "qemu/osdep.h"\n',
                            '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
    x86_changed=True
if 'genesis_note_serial_where("cpus-init")' not in x86_src:
    start='void x86_cpus_init(X86MachineState *x86ms, int default_cpu_version)\n{\n'
    if x86_src.count(start)!=1:
        raise SystemExit('Unexpected x86_cpus_init entry')
    x86_src=x86_src.replace(start, start+'    genesis_note_serial_where("cpus-init");\n', 1)
    loop='''        x86_cpu_new(x86ms, possible_cpus->cpus[i].arch_id, &error_fatal);
    }
'''
    if x86_src.count(loop)!=1:
        raise SystemExit('Unexpected x86 CPU create loop')
    x86_src=x86_src.replace(loop, loop+'    genesis_note_serial_where("after-cpu-new");\n', 1)
    x86_changed=True
newfn='''    Object *cpu = object_new(MACHINE(x86ms)->cpu_type);

    if (!object_property_set_uint(cpu, "apic-id", apic_id, errp)) {
        goto out;
    }
    qdev_realize(DEVICE(cpu), NULL, errp);
'''
newfn2='''    genesis_note_serial_where("cpu-new");
    Object *cpu = object_new(MACHINE(x86ms)->cpu_type);
    genesis_note_serial_where("after-object-new");

    if (!object_property_set_uint(cpu, "apic-id", apic_id, errp)) {
        goto out;
    }
    qdev_realize(DEVICE(cpu), NULL, errp);
    genesis_note_serial_where("after-cpu-realize");
'''
if 'genesis_note_serial_where("after-cpu-realize")' not in x86_src:
    if x86_src.count(newfn)!=1:
        raise SystemExit('Unexpected x86_cpu_new body')
    x86_src=x86_src.replace(newfn, newfn2, 1)
    x86_changed=True
if x86_changed:
    x86.write_text(x86_src)
x86cpu=root/'target/i386/cpu.c'
x86cpu_src=x86cpu.read_text()
x86cpu_changed=False
if 'genesis-fabric.h' not in x86cpu_src:
    x86cpu_src=x86cpu_src.replace('#include "qemu/osdep.h"\n',
                                  '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
    x86cpu_changed=True
if 'genesis_note_serial_where("before-exec-realize")' not in x86cpu_src:
    execr='    cpu_exec_realizefn(cs, &local_err);\n'
    if x86cpu_src.count(execr)!=1:
        raise SystemExit('Unexpected cpu_exec_realizefn site')
    x86cpu_src=x86cpu_src.replace(
        execr,
        '    genesis_note_serial_where("before-exec-realize");\n'+execr+
        '    genesis_note_serial_where("after-exec-realize");\n',
        1)
    x86cpu_changed=True
if 'genesis_note_serial_where("before-init-vcpu")' not in x86cpu_src:
    initv='    qemu_init_vcpu(cs);\n'
    if x86cpu_src.count(initv)!=1:
        raise SystemExit('Unexpected qemu_init_vcpu site')
    x86cpu_src=x86cpu_src.replace(
        initv,
        '    genesis_note_serial_where("before-init-vcpu");\n'+initv+
        '    genesis_note_serial_where("after-init-vcpu");\n',
        1)
    x86cpu_changed=True
if 'genesis_note_serial_where("before-apic-realize")' not in x86cpu_src:
    apic='    x86_cpu_apic_realize(cpu, &local_err);\n'
    if x86cpu_src.count(apic)!=1:
        raise SystemExit('Unexpected APIC realize site')
    x86cpu_src=x86cpu_src.replace(
        apic,
        '    genesis_note_serial_where("before-apic-realize");\n'+apic+
        '    genesis_note_serial_where("after-apic-realize");\n',
        1)
    x86cpu_changed=True
if x86cpu_changed:
    x86cpu.write_text(x86cpu_src)
apic=root/'target/i386/cpu-sysemu.c'
apic_src=apic.read_text()
apic_changed=False
if 'genesis-fabric.h' not in apic_src:
    apic_src=apic_src.replace('#include "qemu/osdep.h"\n',
                              '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
    apic_changed=True
if 'genesis_note_serial_where("before-apic-qdev")' not in apic_src:
    body='''    qdev_realize(DEVICE(cpu->apic_state), NULL, errp);

    /* Map APIC MMIO area */
'''
    repl='''    genesis_note_serial_where("before-apic-qdev");
    qdev_realize(DEVICE(cpu->apic_state), NULL, errp);
    genesis_note_serial_where("after-apic-qdev");

    /* Map APIC MMIO area */
'''
    if apic_src.count(body)!=1:
        raise SystemExit('Unexpected APIC realize body')
    apic_src=apic_src.replace(body, repl, 1)
    apic_src=apic_src.replace(
        '        apic_mmio_map_once = true;\n',
        '        apic_mmio_map_once = true;\n        genesis_note_serial_where("after-apic-mmio");\n',
        1)
    apic_changed=True
if apic_changed:
    apic.write_text(apic_src)
apic_dev=root/'hw/intc/apic.c'
apic_dev_src=apic_dev.read_text()
if 'genesis-fabric.h' not in apic_dev_src:
    apic_dev_src=apic_dev_src.replace('#include "qemu/osdep.h"\n',
                                      '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
if 'genesis_note_serial_where("apic-realize")' not in apic_dev_src:
    marker='    local_apics[s->id] = s;\n'
    if apic_dev_src.count(marker)!=1:
        raise SystemExit('Unexpected local APIC table site')
    apic_dev_src=apic_dev_src.replace(
        marker,
        '    genesis_note_serial_where("apic-realize");\n'
        '    genesis_note_apic_id((unsigned long)s->id, local_apics);\n'
        '    genesis_note_serial_slots("before-local-apics");\n'
        +marker+
        '    genesis_note_serial_slots("after-local-apics-store");\n'
        '    genesis_note_serial_where("after-local-apics");\n',
        1)
apic_dev.write_text(apic_dev_src)
apic_common=root/'hw/intc/apic_common.c'
apic_common_src=apic_common.read_text()
if 'genesis-fabric.h' not in apic_common_src:
    apic_common_src=apic_common_src.replace('#include "qemu/osdep.h"\n',
                                            '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
if 'genesis_note_serial_where("after-vapic-create")' not in apic_common_src and 'genesis_note_serial_where("after-vapic")' in apic_common_src:
    apic_common_src=apic_common_src.replace(
        '    genesis_note_serial_where("after-vapic");\n',
        '    genesis_note_serial_where("after-vapic-create");\n',
        1)
    tpr_existing='''    if (apic_report_tpr_access && info->enable_tpr_reporting) {
        info->enable_tpr_reporting(s, true);
    }
'''
    if apic_common_src.count(tpr_existing)==1:
        apic_common_src=apic_common_src.replace(
            tpr_existing,
            tpr_existing+'    genesis_note_serial_where("after-vapic");\n',
            1)
if 'genesis_note_serial_where("after-apic-class-realize")' not in apic_common_src:
    cls='''    info->realize(dev, errp);
    if (*errp) {
        return;
    }
'''
    if apic_common_src.count(cls)!=1:
        raise SystemExit('Unexpected APIC class realize site')
    apic_common_src=apic_common_src.replace(
        cls,
        cls+'    genesis_note_serial_where("after-apic-class-realize");\n',
        1)
    vapic='''        vapic = sysbus_create_simple("kvmvapic", -1, NULL);
    }
'''
    if apic_common_src.count(vapic)!=1:
        raise SystemExit('Unexpected vapic create site')
    apic_common_src=apic_common_src.replace(
        vapic,
        vapic+'    genesis_note_serial_where("after-vapic-create");\n',
        1)
    tpr='''    if (apic_report_tpr_access && info->enable_tpr_reporting) {
        info->enable_tpr_reporting(s, true);
    }
'''
    if apic_common_src.count(tpr)!=1:
        raise SystemExit('Unexpected APIC TPR reporting site')
    apic_common_src=apic_common_src.replace(
        tpr,
        tpr+'    genesis_note_serial_where("after-vapic");\n',
        1)
apic_common.write_text(apic_common_src)
piix=root/'hw/i386/pc_piix.c'
piix_src=piix.read_text()
piix_changed=False
if 'genesis-fabric.h' not in piix_src:
    piix_src=piix_src.replace('#include "qemu/osdep.h"\n',
                              '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
    piix_changed=True
if 'genesis_note_serial_where("pc-init")' not in piix_src:
    init='    X86MachineState *x86ms = X86_MACHINE(machine);\n'
    # pc_init1 is the first machine initializer in this file.
    if piix_src.count(init)<1:
        raise SystemExit('Unexpected pc_init1 entry')
    piix_src=piix_src.replace(init, init+'    genesis_note_serial_where("pc-init");\n', 1)
    piix_changed=True
if 'genesis_note_serial_where("after-cpus")' not in piix_src:
    cpus='    x86_cpus_init(x86ms, pcmc->default_cpu_version);\n'
    if piix_src.count(cpus)!=1:
        raise SystemExit('Unexpected CPU init site')
    piix_src=piix_src.replace(cpus, cpus+'    genesis_note_serial_where("after-cpus");\n', 1)
    piix_changed=True
if 'genesis_note_serial_where("after-pci-host")' not in piix_src:
    host='        sysbus_realize_and_unref(SYS_BUS_DEVICE(phb), &error_fatal);\n'
    if piix_src.count(host)!=1:
        raise SystemExit('Unexpected PCI host realize site')
    piix_src=piix_src.replace(host, host+'        genesis_note_serial_where("after-pci-host");\n', 1)
    piix_changed=True
if 'genesis_note_serial_where("after-guest-info")' not in piix_src:
    guest='    pc_guest_info_init(pcms);\n'
    if piix_src.count(guest)!=1:
        raise SystemExit('Unexpected guest info site')
    piix_src=piix_src.replace(guest, guest+'    genesis_note_serial_where("after-guest-info");\n', 1)
    piix_changed=True
if 'genesis_note_serial_where("before-memory")' not in piix_src:
    before='        pc_memory_init(pcms, system_memory, rom_memory, hole64_size);\n'
    if piix_src.count(before)!=1:
        raise SystemExit('Unexpected pre-memory site')
    piix_src=piix_src.replace(before, '        genesis_note_serial_where("before-memory");\n'+before, 1)
    piix_changed=True
if 'genesis_note_serial_where("after-memory")' not in piix_src:
    mem='        pc_memory_init(pcms, system_memory, rom_memory, hole64_size);\n'
    if piix_src.count(mem)!=1:
        raise SystemExit('Unexpected PC memory init site')
    piix_src=piix_src.replace(mem, mem+'        genesis_note_serial_where("after-memory");\n', 1)
    piix_changed=True
if 'genesis_note_serial_where("after-southbridge")' not in piix_src:
    south='        pci_realize_and_unref(pci_dev, pci_bus, &error_fatal);\n'
    if piix_src.count(south)!=1:
        raise SystemExit('Unexpected southbridge realize site')
    piix_src=piix_src.replace(south, south+'        genesis_note_serial_where("after-southbridge");\n', 1)
    piix_changed=True
if 'genesis_note_serial_where("after-vga")' not in piix_src:
    vga='    pc_vga_init(isa_bus, pcmc->pci_enabled ? pci_bus : NULL);\n'
    if piix_src.count(vga)!=1:
        raise SystemExit('Unexpected VGA init site')
    piix_src=piix_src.replace(vga, vga+'    genesis_note_serial_where("after-vga");\n', 1)
    piix_changed=True
if piix_changed:
    piix.write_text(piix_src)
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
    new_exit='''    genesis_after_interrupt(cpu);
    /* Finally, check if we need to exit to the main loop.  */
    genesis_note_exitcheck(cpu);
    if (unlikely(qatomic_read(&cpu->exit_request))'''
    if exit_exec.count(old_exit)!=1:
        raise SystemExit('Unexpected exit-request site')
    cpu_exec.write_text(exit_exec.replace(old_exit, new_exit, 1))
exit_exec=cpu_exec.read_text()
if 'genesis_after_interrupt' not in exit_exec:
    old_after='    /* Finally, check if we need to exit to the main loop.  */\n    genesis_note_exitcheck(cpu);'
    new_after='    genesis_after_interrupt(cpu);\n    /* Finally, check if we need to exit to the main loop.  */\n    genesis_note_exitcheck(cpu);'
    if exit_exec.count(old_after)!=1:
        raise SystemExit('Unexpected post-interrupt site')
    cpu_exec.write_text(exit_exec.replace(old_after, new_after, 1))
lookup_exec=cpu_exec.read_text()
if 'genesis_note_lookup' not in lookup_exec:
    old_lookup='''            if (check_for_breakpoints(cpu, pc, &cflags)) {
                break;
            }

            tb = tb_lookup(cpu, pc, cs_base, flags, cflags);'''
    new_lookup='''            if (check_for_breakpoints(cpu, pc, &cflags)) {
                break;
            }

            genesis_note_lookup(cpu);
            tb = tb_lookup(cpu, pc, cs_base, flags, cflags);
            genesis_note_tb(cpu, tb == NULL);'''
    if lookup_exec.count(old_lookup)!=1:
        raise SystemExit('Unexpected TB lookup site')
    cpu_exec.write_text(lookup_exec.replace(old_lookup, new_lookup, 1))
lookup_exec=cpu_exec.read_text()
if 'genesis_note_tb' not in lookup_exec:
    old_tb='''            genesis_note_lookup(cpu);
            tb = tb_lookup(cpu, pc, cs_base, flags, cflags);'''
    new_tb='''            genesis_note_lookup(cpu);
            tb = tb_lookup(cpu, pc, cs_base, flags, cflags);
            genesis_note_tb(cpu, tb == NULL);'''
    if lookup_exec.count(old_tb)!=1:
        raise SystemExit('Unexpected TB result site')
    cpu_exec.write_text(lookup_exec.replace(old_tb, new_tb, 1))
lookup_exec=cpu_exec.read_text()
if 'genesis_note_exception' not in lookup_exec:
    old_ex='''static inline bool cpu_handle_exception(CPUState *cpu, int *ret)
{
    if (cpu->exception_index < 0) {'''
    new_ex='''static inline bool cpu_handle_exception(CPUState *cpu, int *ret)
{
    genesis_note_exception(cpu);
    if (cpu->exception_index < 0) {'''
    if lookup_exec.count(old_ex)!=1:
        raise SystemExit('Unexpected exception handler site')
    cpu_exec.write_text(lookup_exec.replace(old_ex, new_ex, 1))
    lookup_exec=cpu_exec.read_text()
if 'genesis_note_gen' not in lookup_exec:
    old_gen='''                tb = tb_gen_code(cpu, pc, cs_base, flags, cflags);
                mmap_unlock();
'''
    new_gen='''                tb = tb_gen_code(cpu, pc, cs_base, flags, cflags);
                mmap_unlock();
                genesis_note_gen(cpu);
'''
    if lookup_exec.count(old_gen)!=1:
        raise SystemExit('Unexpected TB generation site')
    cpu_exec.write_text(lookup_exec.replace(old_gen, new_gen, 1))
mt=mttcg.read_text()
if 'genesis_cpu_active()) {\n        tcg_register_thread' not in mt and 'if (!genesis_cpu_active()) {\n        tcg_register_thread();' not in mt:
    old_reg='    tcg_register_thread();\n'
    new_reg='''    if (!genesis_cpu_active()) {
        tcg_register_thread();
    }
'''
    if mt.count(old_reg)!=1:
        raise SystemExit('Unexpected TCG thread registration site')
    mttcg.write_text(mt.replace(old_reg, new_reg, 1))
    mt=mttcg.read_text()
if 'if (!genesis_cpu_active())' not in mt:
    old_init='    init_wasm32();\n'
    if mt.count(old_init)!=1:
        raise SystemExit('Unexpected wasm32 init site')
    mttcg.write_text(mt.replace(old_init,
        '    if (!genesis_cpu_active()) {\n        init_wasm32();\n    }\n', 1))
vl=root/'system/vl.c'
vl_src=vl.read_text()
if 'genesis_serial_hds_slot' not in vl_src:
    vl_src=vl_src.replace(
        'Chardev *serial_hd(int i)\n',
        'Chardev ***genesis_serial_hds_slot(void)\n{\n    return &serial_hds;\n}\n\n'
        'int genesis_serial_hds_count(void)\n{\n    return num_serial_hds;\n}\n\n'
        'Chardev *serial_hd(int i)\n',
        1)
    vl.write_text(vl_src)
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
            genesis_note_serial_ptr((uintptr_t)s->chr.chr);
            genesis_note_serial_dev((uintptr_t)s, s->tsr);'''
if 'genesis_note_serial_dev' not in serial_src:
    if 'genesis_note_serial_ptr' in serial_src:
        serial_src=serial_src.replace(
            '            genesis_note_serial_ptr((uintptr_t)s->chr.chr);\n',
            '            genesis_note_serial_ptr((uintptr_t)s->chr.chr);\n            genesis_note_serial_dev((uintptr_t)s, s->tsr);\n',
            1)
    else:
        if serial_src.count(old_serial)!=1:
            raise SystemExit('Unexpected serial transmit site')
        serial_src=serial_src.replace(old_serial, new_serial, 1)
old_realize='''static void serial_realize(DeviceState *dev, Error **errp)
{
    SerialState *s = SERIAL(dev);

    s->modem_status_poll = timer_new_ns(QEMU_CLOCK_VIRTUAL, (QEMUTimerCB *) serial_update_msl, s);

    s->fifo_timeout_timer = timer_new_ns(QEMU_CLOCK_VIRTUAL, (QEMUTimerCB *) fifo_timeout_int, s);
    qemu_register_reset(serial_reset, s);

    qemu_chr_fe_set_handlers(&s->chr, serial_can_receive1, serial_receive1,
                             serial_event, serial_be_change, s, NULL, true);
'''
new_realize='''static void serial_realize(DeviceState *dev, Error **errp)
{
    SerialState *s = SERIAL(dev);

    s->modem_status_poll = timer_new_ns(QEMU_CLOCK_VIRTUAL, (QEMUTimerCB *) serial_update_msl, s);

    s->fifo_timeout_timer = timer_new_ns(QEMU_CLOCK_VIRTUAL, (QEMUTimerCB *) fifo_timeout_int, s);
    qemu_register_reset(serial_reset, s);

    qemu_chr_fe_set_handlers(&s->chr, serial_can_receive1, serial_receive1,
                             serial_event, serial_be_change, s, NULL, true);
    genesis_note_serial_realize((uintptr_t)s, (uintptr_t)&s->chr, (uintptr_t)s->chr.chr);
'''
if 'genesis_note_serial_realize' not in serial_src:
    if serial_src.count(old_realize)!=1:
        raise SystemExit('Unexpected serial realize site')
    serial_src=serial_src.replace(old_realize, new_realize, 1)
serial.write_text(serial_src)
serial_isa=root/'hw/char/serial-isa.c'
serial_isa_src=serial_isa.read_text()
if '#include "genesis-serial.h"' not in serial_isa_src:
    serial_isa_src=serial_isa_src.replace('#include "qemu/osdep.h"\n',
                                          '#include "qemu/osdep.h"\n#include "genesis-serial.h"\n', 1)
old_isa='''    qdev_prop_set_chr(dev, "chardev", chr);
    isa_realize_and_unref(isadev, bus, &error_fatal);
'''
new_isa='''    qdev_prop_set_chr(dev, "chardev", chr);
    genesis_note_serial_bind(index, (uintptr_t)chr, chr ? chr->label : NULL,
                             (uintptr_t)ISA_SERIAL(dev)->state.chr.chr);
    isa_realize_and_unref(isadev, bus, &error_fatal);
'''
if 'genesis_note_serial_bind' not in serial_isa_src:
    if serial_isa_src.count(old_isa)!=1:
        raise SystemExit('Unexpected ISA serial bind site')
    serial_isa_src=serial_isa_src.replace(old_isa, new_isa, 1)
serial_isa.write_text(serial_isa_src)
mt=mttcg.read_text()
if 'genesis_note_local_cpu' not in mt:
    old_wait='''        qatomic_set_mb(&cpu->exit_request, 0);
        qemu_wait_io_event(cpu);
    } while (!cpu->unplug || cpu_can_run(cpu));'''
    new_wait='''        qatomic_set_mb(&cpu->exit_request, 0);
        qemu_wait_io_event(cpu);
        genesis_note_local_cpu(cpu);
    } while (!cpu->unplug || cpu_can_run(cpu));'''
    if mt.count(old_wait)!=1:
        raise SystemExit('Unexpected MTTCG wait site for local CPU samples')
    mttcg.write_text(mt.replace(old_wait, new_wait, 1))
ops=root/'accel/tcg/tcg-accel-ops.c'
ops_src=ops.read_text()
if 'genesis-fabric.h' not in ops_src:
    ops_src=ops_src.replace('#include "qemu/osdep.h"\n',
                            '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
if 'genesis_note_wakeup' not in ops_src:
    old_kick='''    if (!qemu_cpu_is_self(cpu)) {
        qemu_cpu_kick(cpu);
    } else {'''
    new_kick='''    if (!qemu_cpu_is_self(cpu)) {
        qemu_cpu_kick(cpu);
        genesis_note_wakeup();
    } else {'''
    if ops_src.count(old_kick)!=1:
        raise SystemExit('Unexpected vCPU wakeup site')
    ops_src=ops_src.replace(old_kick, new_kick, 1)
ops.write_text(ops_src)
tbmaint=root/'accel/tcg/tb-maint.c'
tb_src=tbmaint.read_text()
if 'genesis-fabric.h' not in tb_src:
    tb_src=tb_src.replace('#include "qemu/osdep.h"\n',
                          '#include "qemu/osdep.h"\n#include "genesis-fabric.h"\n', 1)
if 'genesis_note_flush' not in tb_src:
    old_flush='''void tb_flush(CPUState *cpu)
{
    if (tcg_enabled()) {'''
    new_flush='''void tb_flush(CPUState *cpu)
{
    genesis_note_flush();
    if (tcg_enabled()) {'''
    if tb_src.count(old_flush)!=1:
        raise SystemExit('Unexpected tb_flush site')
    tb_src=tb_src.replace(old_flush, new_flush, 1)
if 'genesis_note_flush_done' not in tb_src:
    old_done='''    did_flush = true;

    CPU_FOREACH(cpu) {'''
    new_done='''    did_flush = true;
    genesis_note_flush_done();

    CPU_FOREACH(cpu) {'''
    if tb_src.count(old_done)!=1:
        raise SystemExit('Unexpected tb flush completion site')
    tb_src=tb_src.replace(old_done, new_done, 1)
tbmaint.write_text(tb_src)
print('Genesis RAM/CPU fabric hooks installed:', root)
