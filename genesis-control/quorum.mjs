// Fixed-membership, crash-fault quorum certificate prototype for immutable
// disk receipts. This does not implement election, revoting or membership changes.
import {sha256} from '../genesis-storage/disk.mjs';
export const VOTERS=5,QUORUM=3,EPOCH='genesis-control-lab-v1';
const enc=new TextEncoder();
const must=(ok,why)=>{if(!ok)throw Error(why);};
const hash=h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h);
const id=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(s);
const seq=n=>Number.isSafeInteger(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER-1;
const un64=s=>{must(typeof s==='string'&&s.length<256,'Invalid signature/key length');return Uint8Array.from(atob(s),x=>x.charCodeAt(0));};
const canonical=p=>enc.encode(JSON.stringify({version:1,epoch:EPOCH,diskId:p.diskId,generation:p.generation,manifest:p.manifest,parent:p.parent}));
export function validateProposal(p){
  must(p?.version===1&&p.epoch===EPOCH&&id(p.diskId)&&seq(p.generation)&&hash(p.manifest)&&
    (p.generation===0?p.parent===null:hash(p.parent)),'Invalid head proposal');
  return p;
}
export async function proposalId(p){return sha256(canonical(validateProposal(p)));}
export async function voteMessage(p){return enc.encode('GENESIS_HEAD_V1:'+await proposalId(p));}
export function validateRoster(roster){
  must(Array.isArray(roster)&&roster.length===VOTERS&&roster.every(r=>id(r.id)&&typeof r.publicKey==='string')&&
    new Set(roster.map(r=>r.id)).size===VOTERS&&new Set(roster.map(r=>r.publicKey)).size===VOTERS,'Expected five pinned distinct voters and keys');
  return roster;
}
export async function verifyVote(proposal,vote,roster){
  const entry=validateRoster(roster).find(r=>r.id===vote?.voter);
  if(!entry)return false;
  try{
    const key=await crypto.subtle.importKey('spki',un64(entry.publicKey),{name:'Ed25519'},false,['verify']);
    const signature=un64(vote.signature);
    return signature.length===64&&await crypto.subtle.verify('Ed25519',key,signature,await voteMessage(proposal));
  }catch{return false;}
}
export async function verifyCertificate(cert,roster){
  validateProposal(cert?.proposal);validateRoster(roster);
  must(Array.isArray(cert.votes)&&cert.votes.length>=QUORUM&&cert.votes.length<=VOTERS&&
    new Set(cert.votes.map(v=>v?.voter)).size===cert.votes.length,'Certificate requires distinct quorum signatures');
  must((await Promise.all(cert.votes.map(v=>verifyVote(cert.proposal,v,roster)))).every(Boolean),'Invalid quorum signature');
  return cert;
}
export async function makeProposal(receipt,parent,roster){
  must(receipt&&id(receipt.id)&&seq(receipt.generation)&&hash(receipt.manifest),'Invalid immutable disk receipt');
  if(parent){
    await verifyCertificate(parent,roster);
    must(receipt.id===parent.proposal.diskId&&receipt.generation===parent.proposal.generation+1,'Receipt does not extend certified head');
  }else must(receipt.generation===0,'Genesis receipt required');
  return {version:1,epoch:EPOCH,diskId:receipt.id,generation:receipt.generation,manifest:receipt.manifest,parent:parent?await proposalId(parent.proposal):null};
}
export async function validateParent(p,parent,roster){
  validateProposal(p);
  if(p.generation===0){must(parent===null,'Genesis cannot have a parent');return;}
  await verifyCertificate(parent,roster);
  must(parent.proposal.diskId===p.diskId&&parent.proposal.generation+1===p.generation&&
    await proposalId(parent.proposal)===p.parent,'Uncertified or incorrect predecessor');
}
export function receiptFromCertificate(cert){const p=validateProposal(cert.proposal);return Object.freeze({id:p.diskId,generation:p.generation,manifest:p.manifest});}
function validPeers(peers,roster){
  validateRoster(roster);
  must(Array.isArray(peers)&&peers.length>=QUORUM&&peers.length<=VOTERS&&new Set(peers.map(p=>p.id)).size===peers.length&&
    peers.every(p=>roster.some(r=>r.id===p.id)&&typeof p.call==='function'),'At least three distinct pinned voters required');
}
async function gather(peers,fn){return (await Promise.allSettled(peers.map(fn))).flatMap(x=>x.status==='fulfilled'?[x.value]:[]);}
export async function collectCertificate(receipt,parent,peers,roster){
  validPeers(peers,roster);
  const proposal=await makeProposal(receipt,parent,roster);
  const votes=await gather(peers,async p=>{
    const value=await p.call('vote',{proposal,parent});
    must(value?.voter===p.id&&await verifyVote(proposal,value,roster),'Invalid voter response');return value;
  });
  must(votes.length>=QUORUM,'No quorum certificate; proposal remains unacknowledged');
  return verifyCertificate({proposal,votes:votes.sort((a,b)=>a.voter.localeCompare(b.voter))},roster);
}
export async function publishCertificate(cert,peers,roster){
  validPeers(peers,roster);await verifyCertificate(cert,roster);
  const expected=await proposalId(cert.proposal);
  const acks=await gather(peers,async p=>{
    const value=await p.call('publish',{cert});
    must(value?.voter===p.id&&value.proposalId===expected,'Invalid publication acknowledgement');return p.id;
  });
  must(acks.length>=QUORUM,'Certificate publication not acknowledged by a quorum');
  return {cert,persistedBy:acks};
}
export async function commitHead(receipt,parent,peers,roster){
  return publishCertificate(await collectCertificate(receipt,parent,peers,roster),peers,roster);
}
// Need a read quorum even if one surviving voter carries the latest certificate.
// Every acknowledged publish quorum intersects every read quorum of three.
export async function recoverHead(diskId,peers,roster){
  must(id(diskId),'Invalid disk id');validPeers(peers,roster);
  const replies=await gather(peers,async p=>{
    const value=await p.call('head',{diskId});
    must(value?.voter===p.id,'Wrong voter identity');
    if(value.cert){await verifyCertificate(value.cert,roster);must(value.cert.proposal.diskId===diskId,'Wrong disk certificate');}
    return value.cert||null;
  });
  must(replies.length>=QUORUM,'No read quorum; refuse to select latest disk receipt');
  let latest=null;
  const observed=new Map();
  for(const cert of replies.filter(Boolean)){
    const generation=cert.proposal.generation,hash=await proposalId(cert.proposal);
    if(observed.has(generation))must(observed.get(generation)===hash,'Conflicting certificates detected');
    observed.set(generation,hash);
    if(!latest||generation>latest.proposal.generation)latest=cert;
  }
  return latest;
}
// Recover a vote quorum a publisher collected but failed to publish. A split
// with fewer than three matching durable votes is intentionally unresolved.
export async function recoverUnpublished(diskId,generation,peers,roster){
  must(id(diskId)&&seq(generation),'Invalid vote lookup');validPeers(peers,roster);
  const replies=await gather(peers,async p=>{
    const value=await p.call('get-vote',{diskId,generation});
    must(value?.voter===p.id,'Wrong voter identity');
    if(!value.record)return null;
    const {proposal,vote}=value.record;
    must(proposal.diskId===diskId&&proposal.generation===generation&&vote.voter===p.id&&await verifyVote(proposal,vote,roster),'Invalid durable vote');
    return {proposal,vote};
  });
  must(replies.length>=QUORUM,'No read quorum for unpublished votes');
  const groups=new Map();
  for(const r of replies.filter(Boolean)){
    const h=await proposalId(r.proposal);
    const group=groups.get(h)||{proposal:r.proposal,votes:[]};
    group.votes.push(r.vote);groups.set(h,group);
  }
  const candidates=[...groups.values()].filter(g=>g.votes.length>=QUORUM);
  must(candidates.length<=1,'Conflicting durable vote quorums');
  if(!candidates.length)return null;
  return publishCertificate(candidates[0],peers,roster);
}
export function httpVoter({id,url,token}){
  return {id,async call(op,p){
    const response=await fetch(url+'/rpc',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({op,p}),signal:AbortSignal.timeout(3000)});
    must(response.ok,'Voter rejected '+op);return response.json();
  }};
}
