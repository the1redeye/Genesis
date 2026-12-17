import {createPager,PAGE} from './pages.mjs';
import {httpProvider,sha256} from '../genesis-storage/disk.mjs';
const check=(ok,s)=>{if(!ok)throw Error(s)};
const N=8,WORDS=PAGE/4;
export function installSpan(){
  const Original=globalThis.Worker;
  let ram;
  class RamWorker extends Original{
    constructor(...args){
      super(...args);
      this.addEventListener('message',e=>{
        const m=e.data;
        if(m?.cmd!=='genesis-ram-span')return;
        e.stopImmediatePropagation();
        check(!ram&&m.buffer instanceof SharedArrayBuffer&&m.size===256*1024*1024&&m.base%4===0,'Invalid PC RAM span');
        ram=new Uint32Array(m.buffer,m.base,m.size/4);
      },{capture:true});
    }
  }
  globalThis.Worker=RamWorker;
  return {get:()=>ram,close:()=>{globalThis.Worker=Original;}};
}
export function liveProbe(config,kill,report,providers=null,onControl=null){
  const peers=providers??config.map(httpProvider),pager=createPager(peers.slice(0,5),N);
  const state=report.ram={phase:0,pages:N,bytes:N*PAGE,losses:[],guestChecks:[],repaired:0};
  let pages,cmd,digests,previous,finished;
  function locate(ram){
    check(ram,'Missing PC RAM span');
    const slots=new Map();
    for(let i=0;i<ram.length;i+=WORDS){
      if(ram[i]!==0x47525047||ram[i+1]!==0x51bca327||ram[i+3]!==1)continue;
      const n=ram[i+2];
      if(n>N||ram[i+WORDS-1]!==((0x92cd33e1^n)>>>0))continue;
      check(!slots.has(n),'Duplicate pinned page');slots.set(n,i);
    }
    check(slots.size===N+1,'Missing pinned guest pages');
    pages=Array.from({length:N},(_,n)=>new Uint8Array(ram.buffer,ram.byteOffset+slots.get(n)*4,PAGE));
    if(onControl)onControl(ram.subarray(slots.get(N),slots.get(N)+WORDS));
    cmd=ram.subarray(slots.get(N)+4,slots.get(N)+5);
    check(Atomics.load(cmd,0)===0,'Unexpected initial command');
  }
  async function evict(round){
    digests=[];
    for(const [i,page] of pages.entries()){
      const hash=await sha256(page.slice());
      check(!previous||previous[i]!==hash,'Guest did not rewrite every page');
      digests.push(hash);
      check(await pager.write(i,page)===round,'Wrong RAM version');
    }
    for(const p of pages)p.fill(0);
    Atomics.store(cmd,0,++state.phase);
  }
  async function restore(round){
    const indices=round===1?[0,1]:[2,3];
    const pids=await kill(indices);
    check(pids.length===2&&pids.every((pid,i)=>pid===(config[indices[i]].sessionId??config[indices[i]].pid)),'Unverified RAM process loss');
    state.losses.push(pids);
    for(const [i,p] of pages.entries()){
      check(p.every(x=>!x),'Guest changed evicted RAM');
      const bytes=await pager.read(i);
      check(await sha256(bytes)===digests[i],'Wrong remote page');
      p.set(bytes);
    }
    Atomics.store(cmd,0,++state.phase);
  }
  return async(ram,serial,beats)=>{
    const lines=serial.split(/\r?\n/).slice(0,-1).filter(l=>l.startsWith('GENESIS_RAM_'));
    const expected=['GENESIS_RAM_READY pages=8','GENESIS_RAM_EMPTY round=1','GENESIS_RAM_RESTORED round=1',
      'GENESIS_RAM_EMPTY round=2','GENESIS_RAM_RESTORED round=2'];
    check(lines.length<=state.phase+1&&lines.every((l,i)=>l===expected[i]),'Invalid guest RAM sequence');
    if(!lines.length||lines.length<=state.phase)return false;
    if(state.phase===0){locate(ram);state.startHeartbeat=beats;await evict(1);}
    else if(state.phase===1||state.phase===3){await restore((state.phase+1)/2);}
    else if(state.phase===2){
      state.guestChecks.push(1);
      state.repaired=await pager.repair([peers[5],peers[6],...peers.slice(2,5)]);
      check(state.repaired===N,'Incomplete RAM repair');
      previous=digests;await evict(2);
    }else{
      if(finished===undefined){finished=beats;state.guestChecks.push(2);}
      if(beats>=finished+2){state.endHeartbeat=beats;state.passed=true;return true;}
    }
    return false;
  };
}
