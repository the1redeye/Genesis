// Local acceptance harness for the durable providers. A distinct origin,
// endpoint and OS PID identify each temporary replica. No production enrollment.
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
export async function createDurableHarness(origin){
  const root=await mkdtemp(path.join(tmpdir(),'genesis-qemu-writable-'));
  const token=randomBytes(32).toString('hex'),controlToken=randomBytes(32).toString('hex'),peers=[];
  async function stop(p){
    if(!p||p.child.exitCode!==null||p.child.signalCode!==null)return;
    const done=once(p.child,'exit');p.child.kill('SIGKILL');await done;
  }
  async function close(){await Promise.allSettled(peers.map(stop));await rm(root,{recursive:true,force:true});}
  try{
    await Promise.all(Array.from({length:5},async(_,i)=>{
      const dir=path.join(root,'peer-'+i);await mkdir(dir);
      const child=fork(fileURLToPath(new URL('../provider.mjs',import.meta.url)),[],{stdio:['ignore','ignore','inherit','ipc'],env:{
        ...process.env,GENESIS_DISK_DIR:dir,GENESIS_DISK_TOKEN:token,GENESIS_DISK_ALLOWED_ORIGIN:origin}});
      const p={id:'disk-provider-'+i,pid:child.pid,child};peers[i]=p;
      const m=await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Durable provider start timeout')),5000);
        child.once('message',m=>{clearTimeout(timer);resolve(m);});
        child.once('error',e=>{clearTimeout(timer);reject(e);});
        child.once('exit',code=>{clearTimeout(timer);reject(Error('Durable provider exited '+code));});
      });
      if(m.pid!==p.pid||!Number.isInteger(m.port))throw Error('Wrong durable provider identity');
      p.url='http://127.0.0.1:'+m.port;
    }));
    if(new Set(peers.map(p=>p.pid)).size!==5)throw Error('Duplicate durable provider process');
  }catch(e){await close();throw e;}
  return {
    config:()=>({controlToken,providers:peers.map(({id,pid,url})=>({id,pid,url,token}))}),
    authorize:value=>typeof value==='string'&&value===controlToken,
    async failTwo(){
      await Promise.all(peers.slice(0,2).map(stop));
      if(peers.slice(0,2).some(p=>p.child.signalCode!=='SIGKILL'))throw Error('Durable provider not killed');
      return {terminated:peers.slice(0,2).map(p=>p.pid)};
    },
    close
  };
}
