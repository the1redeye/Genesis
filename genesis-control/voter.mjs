// Durable single-vote-per-generation metadata voter (crash faults).
import http from 'node:http';
import path from 'node:path';
import {mkdir,open,readFile,readdir,link,unlink} from 'node:fs/promises';
import {randomUUID,sign,createPrivateKey,createPublicKey,timingSafeEqual} from 'node:crypto';
import {validateRoster,validateProposal,verifyCertificate,proposalId,voteMessage,validateParent} from './quorum.mjs';
const dir=process.env.GENESIS_VOTER_DIR,token=process.env.GENESIS_VOTER_TOKEN,voter=process.env.GENESIS_VOTER_ID;
if(!dir||!token||token.length<32||!voter)throw Error('Missing voter configuration');
const roster=validateRoster(JSON.parse(process.env.GENESIS_VOTER_ROSTER));
const key=createPrivateKey(await readFile(path.join(dir,'private.pem'),'utf8'));
if(createPublicKey(key).export({type:'spki',format:'der'}).toString('base64')!==roster.find(r=>r.id===voter)?.publicKey)throw Error('Wrong voter signing key');
const must=(ok,s)=>{if(!ok)throw Error(s);};
const validId=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(s);
const validGen=n=>Number.isSafeInteger(n)&&n>=0;
const maxBody=128*1024;
async function load(file){try{return JSON.parse(await readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function file(kind,diskId,generation){
  must(validId(diskId)&&validGen(generation),'Invalid record identity');
  return path.join(dir,kind+'-'+diskId+'-'+generation+'.json');
}
// Atomic no-overwrite publication: two competing RPCs cannot both win.
// Persist file and directory before replying.
async function persist(file,value){
  const tmp=path.join(dir,'.tmp-'+randomUUID());
  try{
    const f=await open(tmp,'wx',0o600);
    try{await f.writeFile(JSON.stringify(value));await f.sync();}finally{await f.close();}
    try{await link(tmp,file);}catch(e){if(e.code!=='EEXIST')throw e;}
    const existing=await load(file);must(existing,'Record missing after install');
    const d=await open(dir,'r');try{await d.sync();}finally{await d.close();}
    return existing;
  }finally{await unlink(tmp).catch(()=>{});}
}
async function accept(cert){
  await verifyCertificate(cert,roster);const p=cert.proposal;
  const old=await persist(file('cert',p.diskId,p.generation),cert);
  await verifyCertificate(old,roster);
  must(await proposalId(old.proposal)===await proposalId(p),'Conflicting certificate');
  return old;
}
async function head(diskId){
  must(validId(diskId),'Invalid disk id');
  const prefix='cert-'+diskId+'-';
  const gens=(await readdir(dir)).flatMap(f=>{
    if(!f.startsWith(prefix)||!f.endsWith('.json'))return [];
    const n=f.slice(prefix.length,-5);
    return /^\d+$/.test(n)&&validGen(Number(n))?[Number(n)]:[];
  }).sort((a,b)=>b-a);
  if(!gens.length)return null;
  const cert=await load(file('cert',diskId,gens[0]));await verifyCertificate(cert,roster);
  must(cert.proposal.diskId===diskId&&cert.proposal.generation===gens[0],'Corrupted cert index');return cert;
}
async function dispatch(op,p){
  if(op==='head')return {voter,cert:await head(p.diskId)};
  if(op==='get-vote')return {voter,record:await load(file('vote',p.diskId,p.generation))};
  if(op==='publish'){const cert=await accept(p.cert);return {voter,proposalId:await proposalId(cert.proposal)};}
  if(op==='vote'){
    const proposal=validateProposal(p.proposal);
    await validateParent(proposal,p.parent,roster);
    if(p.parent)await accept(p.parent);
    const latest=await head(proposal.diskId);
    if(latest)must(latest.proposal.generation<proposal.generation||await proposalId(latest.proposal)===await proposalId(proposal),'Stale or conflicting proposal');
    const vote={voter,signature:sign(null,await voteMessage(proposal),key).toString('base64')};
    const existing=await persist(file('vote',proposal.diskId,proposal.generation),{proposal,vote});
    must(await proposalId(existing.proposal)===await proposalId(proposal),'Voter already chose a different proposal for this generation');
    return existing.vote;
  }
  throw Error('Unknown voter operation');
}
const server=http.createServer(async(req,res)=>{
  const end=(status,body)=>{const data=JSON.stringify(body);res.writeHead(status,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data),'Cache-Control':'no-store'});res.end(data);};
  const a=Buffer.from(req.headers.authorization||''),b=Buffer.from('Bearer '+token);
  if(a.length!==b.length||!timingSafeEqual(a,b))return end(401,{error:'Unauthorized'});
  if(req.method!=='POST'||req.url!=='/rpc')return end(404,{error:'Not found'});
  try{
    const chunks=[];let size=0;
    for await(const chunk of req){size+=chunk.length;if(size>maxBody)return end(413,{error:'Too large'});chunks.push(chunk);}
    const {op,p}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return end(200,await dispatch(op,p));
  }catch{return end(409,{error:'Rejected voter operation'});}
});
server.listen(0,'127.0.0.1',()=>process.send?.({pid:process.pid,port:server.address().port,voter}));
