// Per-generation Paxos for immutable disk receipts. Honest crash-fault
// proposers/acceptors, fixed roster. Not Byzantine consensus or a lease.
import {validateProposal,validateRoster,proposalId,QUORUM,VOTERS,httpVoter} from './quorum.mjs';
export {httpVoter};
const must=(v,s)=>{if(!v)throw Error(s);};
const enc=new TextEncoder();
const id=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(s);
const gen=g=>Number.isSafeInteger(g)&&g>=0;
export function validateBallot(b){
  must(b&&Number.isSafeInteger(b.round)&&b.round>0&&id(b.proposer),'Bad ballot');return b;
}
export function compare(a,b){
  if(!a)return b?-1:0;if(!b)return 1;
  return a.round===b.round?(a.proposer===b.proposer?0:a.proposer>b.proposer?1:-1):a.round>b.round?1:-1;
}
export function newBallot(round=1){return validateBallot({round,proposer:crypto.randomUUID()});}
export function validateSlot(diskId,generation){must(id(diskId)&&gen(generation),'Bad disk slot');}
export async function acceptedMessage(ballot,proposal){
  validateBallot(ballot);return enc.encode(JSON.stringify(['GENESIS_PAXOS_ACCEPT_V1',ballot.round,ballot.proposer,await proposalId(proposal)]));
}
export async function verifyAccepted(record,roster,voter){
  try{
    const entry=validateRoster(roster).find(r=>r.id===record?.vote?.voter&&(!voter||r.id===voter));
    if(!entry)return false;
    const key=await crypto.subtle.importKey('spki',Uint8Array.from(atob(entry.publicKey),c=>c.charCodeAt(0)),'Ed25519',false,['verify']);
    const sig=Uint8Array.from(atob(record.vote.signature),c=>c.charCodeAt(0));
    return sig.length===64&&await crypto.subtle.verify('Ed25519',key,sig,await acceptedMessage(record.ballot,record.proposal));
  }catch{return false;}
}
export async function verifyCert(cert,roster){
  validateProposal(cert?.proposal);validateBallot(cert.ballot);validateRoster(roster);
  must(Array.isArray(cert.votes)&&cert.votes.length>=QUORUM&&cert.votes.length<=VOTERS&&new Set(cert.votes.map(v=>v?.voter)).size===cert.votes.length,'Need distinct quorum');
  must((await Promise.all(cert.votes.map(v=>verifyAccepted({ballot:cert.ballot,proposal:cert.proposal,vote:v},roster)))).every(Boolean),'Bad ballot certificate signatures');
  return cert;
}
export async function validateParent(proposal,parent,roster){
  validateProposal(proposal);
  if(proposal.generation===0){must(parent===null,'Unexpected genesis parent');return;}
  await verifyCert(parent,roster);
  must(parent.proposal.diskId===proposal.diskId&&parent.proposal.generation===proposal.generation-1&&await proposalId(parent.proposal)===proposal.parent,'Bad predecessor certificate');
}
export async function makeProposal(receipt,parent,roster){
  const proposal={version:1,epoch:'genesis-control-lab-v1',diskId:receipt.id,generation:receipt.generation,manifest:receipt.manifest,parent:parent?await proposalId(parent.proposal):null};
  await validateParent(proposal,parent,roster);return proposal;
}
export function receipt(cert){const p=validateProposal(cert.proposal);return {id:p.diskId,generation:p.generation,manifest:p.manifest};}
function validatePeers(peers,roster){
  validateRoster(roster);must(peers.length>=QUORUM&&peers.length<=VOTERS&&new Set(peers.map(p=>p.id)).size===peers.length&&peers.every(p=>roster.some(r=>r.id===p.id)&&typeof p.call==='function'),'Need distinct pinned quorum peers');
}
async function gather(peers,fn){return (await Promise.allSettled(peers.map(fn))).flatMap(r=>r.status==='fulfilled'?[r.value]:[]);}
export async function prepare(diskId,generation,ballot,peers,roster){
  validateSlot(diskId,generation);validateBallot(ballot);validatePeers(peers,roster);
  const replies=await gather(peers,async p=>{
    const r=await p.call('prepare',{diskId,generation,ballot});
    must(r.voter===p.id&&compare(validateBallot(r.promised),ballot)>=0,'Bad promise');
    if(r.accepted){
      must(await verifyAccepted(r.accepted,roster,p.id)&&r.accepted.proposal.diskId===diskId&&r.accepted.proposal.generation===generation&&compare(r.accepted.ballot,r.promised)<=0,'Bad accepted record');
    }
    return r;
  });
  const promises=replies.filter(r=>compare(r.promised,ballot)===0&&r.ok===true);
  const highest=replies.reduce((b,r)=>compare(r.promised,b)>0?r.promised:b,ballot);
  if(promises.length<QUORUM)return {ok:false,highest};
  let accepted=null;
  for(const r of promises){
    const a=r.accepted;
    if(!a)continue;
    if(accepted&&compare(a.ballot,accepted.ballot)===0)must(await proposalId(a.proposal)===await proposalId(accepted.proposal),'Conflicting accepted values for one ballot');
    if(!accepted||compare(a.ballot,accepted.ballot)>0)accepted=a;
  }
  return {ok:true,highest,accepted,promises:promises.map(r=>r.voter)};
}
export async function accept(ballot,proposal,parent,peers,roster){
  validatePeers(peers,roster);validateBallot(ballot);await validateParent(proposal,parent,roster);
  const votes=await gather(peers,async p=>{
    const r=await p.call('accept',{ballot,proposal,parent});
    must(r.voter===p.id&&await verifyAccepted({ballot,proposal,vote:r},roster,p.id),'Bad accept response');return r;
  });
  if(votes.length<QUORUM)return null;
  return verifyCert({ballot,proposal,votes},roster);
}
export async function publish(cert,peers,roster){
  validatePeers(peers,roster);await verifyCert(cert,roster);const hash=await proposalId(cert.proposal);
  const ids=await gather(peers,async p=>{
    const r=await p.call('publish',{cert});must(r.voter===p.id&&r.proposalId===hash,'Bad publish ack');return p.id;
  });
  must(ids.length>=QUORUM,'Uncertain publication: recover before retrying');return {cert,persistedBy:ids};
}
// One higher-ballot proposer learns any prior accepted value from a majority.
// A competing caller may choose a different value than its submitted candidate.
// Never report the caller's candidate as committed unless it actually won.
export async function choose({diskId,generation,parent=null,candidate=null,peers,roster,maxAttempts=8}){
  validateSlot(diskId,generation);validatePeers(peers,roster);
  if(candidate){await validateParent(candidate,parent,roster);must(candidate.diskId===diskId&&candidate.generation===generation,'Wrong candidate slot');}
  let round=1;
  for(let n=0;n<maxAttempts;n++){
    const ballot=newBallot(round),phase=await prepare(diskId,generation,ballot,peers,roster);
    if(!phase.ok){round=phase.highest.round+1;continue;}
    const proposal=phase.accepted?.proposal||candidate;
    if(!proposal)return null; // no accepted value to recover from this quorum
    const cert=await accept(ballot,proposal,parent,peers,roster);
    if(cert)return publish(cert,peers,roster);
    round=Math.max(round,phase.highest.round)+1;
  }
  throw Error('No stable ballot quorum; retry with recovery');
}
export async function head(diskId,peers,roster){
  validateSlot(diskId,0);validatePeers(peers,roster);
  const replies=await gather(peers,async p=>{
    const r=await p.call('head',{diskId});must(r.voter===p.id,'Wrong peer');
    if(r.cert){await verifyCert(r.cert,roster);must(r.cert.proposal.diskId===diskId,'Wrong certificate disk');}
    return r.cert||null;
  });
  must(replies.length>=QUORUM,'No read quorum');
  let latest=null;
  for(const cert of replies.filter(Boolean)){
    if(latest&&cert.proposal.generation===latest.proposal.generation)must(await proposalId(cert.proposal)===await proposalId(latest.proposal),'Conflicting certified heads');
    if(!latest||cert.proposal.generation>latest.proposal.generation)latest=cert;
  }
  return latest;
}
