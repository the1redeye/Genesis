// Durable one-slot Paxos acceptor. Serialized RPCs and atomic fsync+rename
// keep promise and accepted record consistent across abrupt process restarts.
import http from 'node:http';
import path from 'node:path';
import {open,readFile,readdir,rename,unlink} from 'node:fs/promises';
import {randomUUID,sign,createPrivateKey,createPublicKey,timingSafeEqual} from 'node:crypto';
import {validateRoster,validateProposal,proposalId} from './quorum.mjs';
import {validateSlot,validateBallot,compare,acceptedMessage,verifyAccepted,verifyCert,validateParent} from './ballot.mjs';
const dir=process.env.GENESIS_VOTER_DIR,token=process.env.GENESIS_VOTER_TOKEN,voter=process.env.GENESIS_VOTER_ID;
if(!dir||!token||token.length<32||!voter)throw Error('Missing acceptor configuration');
const roster=validateRoster(JSON.parse(process.env.GENESIS_VOTER_ROSTER));
const key=createPrivateKey(await readFile(path.join(dir,'private.pem'),'utf8'));
if(createPublicKey(key).export({type:'spki',format:'der'}).toString('base64')!==roster.find(r=>r.id===voter)?.publicKey)throw Error('Wrong key');
const must=(ok,s)=>{if(!ok)throw Error(s);};
function file(diskId,generation){validateSlot(diskId,generation);return path.join(dir,'slot-'+diskId+'-'+generation+'.json');}
async function load(diskId,generation){
  let s;
  try{s=JSON.parse(await readFile(file(diskId,generation),'utf8'));}catch(e){if(e.code==='ENOENT')return {promised:null,accepted:null,cert:null};throw e;}
  if(s.promised)validateBallot(s.promised);
  if(s.accepted)must(s.accepted.proposal.diskId===diskId&&s.accepted.proposal.generation===generation&&compare(s.promised,s.accepted.ballot)>=0&&await verifyAccepted(s.accepted,roster,voter),'Corrupt accepted record');
  if(s.cert){await verifyCert(s.cert,roster);must(s.cert.proposal.diskId===diskId&&s.cert.proposal.generation===generation,'Corrupt certificate');}
  return s;
}
async function save(diskId,generation,s){
  const tmp=path.join(dir,'.tmp-'+randomUUID());
  try{
    const f=await open(tmp,'wx',0o600);try{await f.writeFile(JSON.stringify(s));await f.sync();}finally{await f.close();}
    await rename(tmp,file(diskId,generation));const d=await open(dir,'r');try{await d.sync();}finally{await d.close();}
  }finally{await unlink(tmp).catch(()=>{});}
}
async function install(cert){
  await verifyCert(cert,roster);const p=cert.proposal,s=await load(p.diskId,p.generation);
  if(s.cert)must(await proposalId(s.cert.proposal)===await proposalId(p),'Conflicting learned decision');
  s.cert=cert;await save(p.diskId,p.generation,s);
}
async function dispatch(op,p){
  if(op==='head'){
    validateSlot(p.diskId,0);const prefix='slot-'+p.diskId+'-';
    const gens=(await readdir(dir)).flatMap(f=>f.startsWith(prefix)&&/^\d+\.json$/.test(f.slice(prefix.length))?[Number(f.slice(prefix.length,-5))]:[]).sort((a,b)=>b-a);
    for(const g of gens){const s=await load(p.diskId,g);if(s.cert)return {voter,cert:s.cert};}
    return {voter,cert:null};
  }
  if(op==='publish'){await install(p.cert);return {voter,proposalId:await proposalId(p.cert.proposal)};}
  if(op==='prepare'){
    validateBallot(p.ballot);const s=await load(p.diskId,p.generation);
    if(compare(p.ballot,s.promised)<0)return {voter,ok:false,promised:s.promised,accepted:s.accepted};
    s.promised=p.ballot;await save(p.diskId,p.generation,s);
    return {voter,ok:true,promised:s.promised,accepted:s.accepted};
  }
  if(op==='accept'){
    const proposal=validateProposal(p.proposal),ballot=validateBallot(p.ballot);
    await validateParent(proposal,p.parent,roster);if(p.parent)await install(p.parent);
    const s=await load(proposal.diskId,proposal.generation);
    must(compare(ballot,s.promised)===0,'Ballot not promised');
    if(s.cert)must(await proposalId(s.cert.proposal)===await proposalId(proposal),'Slot already chosen');
    if(s.accepted&&compare(s.accepted.ballot,ballot)===0)must(await proposalId(s.accepted.proposal)===await proposalId(proposal),'One value per ballot');
    const vote={voter,signature:sign(null,await acceptedMessage(ballot,proposal),key).toString('base64')};
    s.accepted={ballot,proposal,vote};await save(proposal.diskId,proposal.generation,s);return vote;
  }
  throw Error('Unknown operation');
}
let queue=Promise.resolve();
const server=http.createServer(async(req,res)=>{
  if(req.headers.origin){
    if(req.headers.origin!==process.env.GENESIS_VOTER_ORIGIN){res.writeHead(403);return res.end();}
    res.setHeader('Access-Control-Allow-Origin',req.headers.origin);
    res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
    if(req.method==='OPTIONS'){res.writeHead(204);return res.end();}
  }
  const end=(status,body)=>{const data=JSON.stringify(body);res.writeHead(status,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data),'Cache-Control':'no-store'});res.end(data);};
  const a=Buffer.from(req.headers.authorization||''),b=Buffer.from('Bearer '+token);
  if(a.length!==b.length||!timingSafeEqual(a,b))return end(401,{error:'Unauthorized'});
  if(req.method!=='POST'||req.url!=='/rpc')return end(404,{error:'Not found'});
  try{
    const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>128*1024)return end(413,{error:'Too large'});chunks.push(chunk);}
    const {op,p}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const work=queue.then(()=>dispatch(op,p));queue=work.catch(()=>{});return end(200,await work);
  }catch{return end(409,{error:'Rejected acceptor operation'});}
});
server.listen(0,'127.0.0.1',()=>process.send?.({pid:process.pid,port:server.address().port,voter}));
