const fs=require('node:fs');
const os=require('node:os');
function read(file){try{return fs.readFileSync(file,'utf8');}catch{return '';}}
function descendantPids(pid){
  const seen=new Set([pid]),stack=[pid];
  while(stack.length){
    const current=stack.pop();
    let tasks=[];
    try{tasks=fs.readdirSync('/proc/'+current+'/task');}catch{continue;}
    for(const tid of tasks){
      const kids=read('/proc/'+current+'/task/'+tid+'/children').trim().split(/\s+/).filter(Boolean).map(Number);
      for(const kid of kids)if(!seen.has(kid)){seen.add(kid);stack.push(kid);}
    }
  }
  return [...seen];
}
function parseStat(text){
  const end=text.lastIndexOf(')');
  if(end<0)return null;
  const comm=text.slice(text.indexOf('(')+1,end);
  const rest=text.slice(end+2).trim().split(/\s+/);
  return {comm,state:rest[0],utime:Number(rest[11])||0,stime:Number(rest[12])||0,processor:Number(rest[36])};
}
function taskInfo(pid,tid,full){
  const stat=parseStat(read('/proc/'+pid+'/task/'+tid+'/stat'));
  if(!stat)return null;
  const status=read('/proc/'+pid+'/task/'+tid+'/status');
  const allowed=(status.match(/^Cpus_allowed_list:\s*(.+)$/m)||[])[1]||'';
  const voluntary=Number((status.match(/^voluntary_ctxt_switches:\s*(\d+)/m)||[])[1]||0);
  const involuntary=Number((status.match(/^nonvoluntary_ctxt_switches:\s*(\d+)/m)||[])[1]||0);
  const wchan=read('/proc/'+pid+'/task/'+tid+'/wchan').trim();
  const cmdline=read('/proc/'+pid+'/cmdline').replace(/\0/g,' ').trim().slice(0,160);
  const info={pid,tid:Number(tid),comm:stat.comm,state:stat.state,cpu:stat.processor,allowed,wchan,ticks:stat.utime+stat.stime,voluntary,involuntary,cmdline};
  if(!full)delete info.cmdline;
  return info;
}
function memAvailableKiB(){
  const match=read('/proc/meminfo').match(/^MemAvailable:\s+(\d+)/m);
  return match?Number(match[1]):-1;
}
function snapshot(root=process.pid,{full=false}={}){
  if(process.platform!=='linux')return {platform:process.platform,load:os.loadavg(),memAvailableKiB:-1,states:{},tasks:[]};
  const tasks=[];
  const states={};
  for(const pid of descendantPids(root)){
    let tids=[];
    try{tids=fs.readdirSync('/proc/'+pid+'/task');}catch{continue;}
    for(const tid of tids){
      const info=taskInfo(pid,tid,true);
      if(!info)continue;
      states[info.state]=(states[info.state]||0)+1;
      if(full||info.state==='R'||info.state==='D'||/qemu|chrom|node|provider|Isolated/i.test(info.comm+' '+info.cmdline)){
        if(!full)delete info.cmdline;
        tasks.push(info);
      }
    }
  }
  const interesting=tasks.filter(task=>/^(chrome|chromium|qemu|headless)/i.test(task.comm||'')||/(^|\/)(chrome|chromium|headless_shell|qemu-system)/i.test(task.cmdline||''));
  const chosen=full?tasks:[...interesting,...tasks.filter(task=>task.state==='R'||task.state==='D')].slice(0,40);
  return {load:os.loadavg(),memAvailableKiB:memAvailableKiB(),taskCount:Object.values(states).reduce((a,b)=>a+b,0),states,qemu:interesting.slice(0,24).map(task=>({pid:task.pid,tid:task.tid,comm:task.comm,state:task.state,cpu:task.cpu,allowed:task.allowed,ticks:task.ticks,wchan:task.wchan})),tasks:chosen};
}
function classify(sample,{frozen=false,guestActive=false,networkError=false}={}){
  if(sample.memAvailableKiB>=0&&sample.memAvailableKiB<256*1024)return 'resource-exhaustion';
  if(networkError&&guestActive)return 'networking';
  if(!frozen)return 'progressing';
  const states=sample.states||{};
  if(states.D)return 'blocked-io';
  if(states.R)return 'starvation-or-livelock';
  if(states.S)return 'deadlock-or-blocked';
  return 'cpu-frozen';
}
function report(label,root=process.pid,options={}){
  const sample=snapshot(root,options);
  const kind=classify(sample,options);
  console.error('GENESIS_PAIR_HOST',label,kind,JSON.stringify({
    load:sample.load,memAvailableKiB:sample.memAvailableKiB,taskCount:sample.taskCount,states:sample.states,
    frozen:!!options.frozen,guest:options.guest||null,
    qemu:sample.qemu||[],
    tasks:(sample.tasks||[]).slice(0,options.full?60:16)
  }));
  return {kind,sample};
}
module.exports={snapshot,classify,report,descendantPids};
if(require.main===module){
  report('self',process.pid,{full:true});
  console.log('GENESIS_PAIR_DIAG_PASSED');
}
