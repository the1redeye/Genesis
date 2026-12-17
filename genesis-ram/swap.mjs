import {capacityStore} from './capacity.mjs';
import {createPager,PAGE} from './pages.mjs';
import {httpProvider} from '../genesis-storage/disk.mjs';
const SIZE=192*1024*1024;
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
export function swapBackend(config,kill,report,trigger="read"){
  const peers=config.map(p=>p.sessionId?p:httpProvider(p));
  const pager=createPager(peers.slice(0,5),SIZE/PAGE);
  const lossTest=config.length===9?{trigger,threshold:trigger==="read"?4096:12288,minimum:128,spares:config.slice(7),kill:()=>kill([2,3])}:null;
  const capacity=capacityStore([config[5],config[6],...config.slice(2,5)],report,lossTest);
  const written=new Map(),recovered=new Map();
  const state=report.swap={writtenPages:0,restoredPages:0,lost:[],flushes:0};
  function record(map,n,start,len){
    const bytes=map.get(n)||new Uint8Array(PAGE);
    bytes.fill(1,start,start+len);map.set(n,bytes);
    return [...map.values()].filter(x=>x.every(Boolean)).length;
  }
  async function transfer(op,offset,length,payload){
    try{
      if(op==='flush'){state.flushes++;return;}
      const output=op==='read'?new Uint8Array(length):null;
      for(let pos=0;pos<length;){
        const n=Math.floor((offset+pos)/PAGE),start=(offset+pos)%PAGE;
        const len=Math.min(PAGE-start,length-pos);
        if(state.repairedSlots&&n){
          const writing=op==='write';
          if(!start&&len===PAGE&&(writing||capacity.has(n))){
            let count=1;
            while(count<16&&pos+(count+1)*PAGE<=length&&(writing||capacity.has(n+count)))count++;
            if(writing)await capacity.write(n,payload.subarray(pos,pos+count*PAGE));
            else output.set(await capacity.read(n,count),pos);
            pos+=count*PAGE;continue;
          }
          const bytes=capacity.has(n)?await capacity.read(n,1):await pager.read(n);
          if(writing){
            bytes.set(payload.subarray(pos,pos+len),start);await capacity.write(n,bytes);
          }else output.set(bytes.subarray(start,start+len),pos);
          pos+=len;continue;
        }
        if(op==='write'){
          const page=len===PAGE?new Uint8Array(PAGE):await pager.read(n);
          page.set(payload.subarray(pos,pos+len),start);
          await pager.write(n,page);
          if(n)state.writtenPages=record(written,n,start,len);
        }else{
          if(n&&written.has(n)&&!state.lost.length){
            check(state.writtenPages===8,'Early page-in before full eviction');
            const killed=await kill([0,1]);
            check(killed.length===2&&killed.every((pid,i)=>pid===(config[i].sessionId??config[i].pid)),'Invalid swap provider loss');
            state.lost=killed;
          }
          const page=await pager.read(n);
          output.set(page.subarray(start,start+len),pos);
          if(n&&written.has(n)&&state.lost.length)state.restoredPages=record(recovered,n,start,len);
        }
        if(!state.repairedSlots&&state.restoredPages===8){
          state.repairedSlots=await pager.repair([peers[5],peers[6],...peers.slice(2,5)]);
        }
        pos+=len;
      }
      return output;
    }catch(e){state.error=String(e);throw e;}
  }
  async function verify(serial){
    const markers=serial.split(/\r?\n/).slice(0,-1).filter(l=>l.startsWith('GENESIS_SWAP_'));
    const match=markers[2]?.match(/^GENESIS_SWAP_RECOVERED pages=8 faults=([1-9][0-9]*)$/);
    check(markers.length===3&&markers[0]==='GENESIS_SWAP_ACTIVE'&&markers[1]==='GENESIS_SWAP_NONRESIDENT pages=8'&&match,'Missing Linux swap proof');
    check(!state.error&&state.writtenPages===8&&state.restoredPages===8&&state.lost.length===2,'Incomplete remote swap recovery');
    state.majorFaults=Number(match[1]);
    check(state.repairedSlots===9,'Expected swap header and eight pages');
    if(lossTest){
      // Called after the guest has finished the pressure test and released
      // the allocation. Repair the separate immutable swap header too.
      await capacity.finishRepair();
      const targets=capacity.active().map(p=>peers[config.indexOf(p)]);
      state.finalRepairedSlots=await pager.repair(targets);
      check(state.finalRepairedSlots===9,'Swap header repair failed');
    }
    state.passed=true;
  }
  // Serialize the final repair sweep with late guest swap traffic.
  let tail=Promise.resolve();
  function enqueue(fn){
    const run=tail.then(fn);
    tail=run.catch(()=>{});
    return run;
  }
  return {size:SIZE,transfer:(...args)=>enqueue(()=>transfer(...args)),
    verify:serial=>enqueue(()=>verify(serial)),verifyCapacity:capacity.verify};
}
