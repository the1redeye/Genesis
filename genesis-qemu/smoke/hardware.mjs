// This fixture's swap and paging proofs depend on exactly 256 MiB.
export function shape(raw){
  const h=JSON.parse(raw);
  if(!h || typeof h.id!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(h.id)||
     h.vcpus!==1||h.memoryMiB!==256)throw Error('Unsupported Genesis reservation');
  return {id:h.id,vcpus:h.vcpus,memoryMiB:h.memoryMiB};
}
export function cpuMemory(params,linux){
  if(params.get('managed')!=='1')return ['-m',linux?'256M':'64M','-smp','1'];
  if(!linux)throw Error('Managed boot requires Linux');
  const h=shape(params.get('hardware'));
  return ['-m',h.memoryMiB+'M','-smp',String(h.vcpus)];
}
// Record launch arguments, not host CPU utilization or observed guest memory.
export function receipt(params,args){
  const h=shape(params.get('hardware'));
  for(const [flag,value] of [['-m',h.memoryMiB+'M'],['-smp',String(h.vcpus)]]){
    const i=args.indexOf(flag);
    if(i<0||i!==args.lastIndexOf(flag)||args[i+1]!==value)
      throw Error('Reservation mismatch '+flag);
  }
  return h;
}
