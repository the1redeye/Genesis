import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
export async function startRamPeers(origin,count=7){
  assert.ok(count===7||count===9);
  const children=[];
async function stop(child){
  if(child.exitCode!==null||child.signalCode!==null)return;
  const done=once(child,'exit');child.kill('SIGKILL');await done;
  assert.equal(child.signalCode,'SIGKILL');
}

  const close=()=>Promise.all(children.map(stop));
  try{
  const configs=await Promise.all(Array.from({length:count},async(_,i)=>{
    const token=randomBytes(32).toString('hex');
    const child=fork(new URL('./peer.mjs',import.meta.url),[],{env:{RAM_TOKEN:token,RAM_ORIGIN:origin}});
    children[i]=child;
    const [m]=await once(child,'message',{signal:AbortSignal.timeout(10000)});
    assert.equal(m.pid,child.pid);
    return {id:'ram-'+i,pid:m.pid,url:'http://127.0.0.1:'+m.port,token};
  }));
  assert.equal(new Set(configs.map(c=>c.pid)).size,count);
  const plan=[[0,1],[2,3],[4]];
  async function kill(indices){
    assert.deepEqual(indices,plan.shift());
    await Promise.all(indices.map(i=>stop(children[i])));
    return indices.map(i=>configs[i].pid);
  }

    return {configs,kill,close};
  }catch(e){await close();throw e;}
}
