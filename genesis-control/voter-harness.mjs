import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export async function createVoters(origin){
const tmp=await mkdtemp(path.join(tmpdir(),'genesis-head-ballot-'));
const token=randomBytes(32).toString('hex'),children=new Set();
const roster=[];

for(let i=0;i<5;i++){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const id='voter-'+i,dir=path.join(tmp,id);
  await mkdir(dir,{mode:0o700});
  await writeFile(path.join(dir,'private.pem'),privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  roster.push({id,publicKey:publicKey.export({type:'spki',format:'der'}).toString('base64')});
}
async function start(i){
  const id=roster[i].id,child=fork(fileURLToPath(new URL('./ballot-voter.mjs',import.meta.url)),[],{stdio:['ignore','ignore','inherit','ipc'],
    env:{GENESIS_VOTER_ORIGIN:origin,GENESIS_VOTER_DIR:path.join(tmp,id),GENESIS_VOTER_ID:id,GENESIS_VOTER_TOKEN:token,GENESIS_VOTER_ROSTER:JSON.stringify(roster)}});
  children.add(child);
  const msg=await new Promise((resolve,reject)=>{
    const t=setTimeout(()=>reject(Error('Voter startup timeout')),5000);
    child.once('message',m=>{clearTimeout(t);resolve(m);});child.once('error',e=>{clearTimeout(t);reject(e);});
    child.once('exit',c=>{clearTimeout(t);reject(Error('Voter exited '+c));});
  });
  assert.equal(msg.pid,child.pid);assert.equal(msg.voter,id);
  const config={id,url:'http://127.0.0.1:'+msg.port,token};
  return {child,pid:child.pid,config};
}
async function stop(child){
  if(child.exitCode!==null||child.signalCode!==null)return;
  const exited=once(child,'exit');child.kill('SIGKILL');await exited;
}
  let members;
  async function close(){
    await Promise.allSettled([...children].map(stop));
    await rm(tmp,{recursive:true,force:true});
  }
  try{members=await Promise.all([0,1,2,3,4].map(start));}
  catch(e){await close();throw e;}
  return {
    config:()=>({roster,voters:members.map(m=>({...m.config,pid:m.pid}))}),
    async failTwo(){
      const victims=members.slice(0,2);
      await Promise.all(victims.map(m=>stop(m.child)));
      assert.ok(victims.every(m=>m.child.signalCode==='SIGKILL'));
      return victims.map(m=>m.pid);
    },close
  };
}
