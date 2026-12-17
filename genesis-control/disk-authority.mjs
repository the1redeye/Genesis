// One active mailbox per disk. A different winner fences this writer.
import {head,choose,httpVoter,makeProposal,receipt} from './ballot.mjs';
const same=(a,b)=>a.id===b.id&&a.generation===b.generation&&a.manifest===b.manifest;
export async function openAuthority(initial,{roster,voters}){
  const peers=voters.map(httpVoter),diskId=initial.id;
  const publications=[];
  let parent=await head(diskId,peers,roster);
  async function check(expected){
    const cert=await head(diskId,peers,roster);
    if(!cert||!same(receipt(cert),expected))throw Error('Published disk version mismatch');
    return cert;
  }
  async function commit(next){
    const candidate=await makeProposal(next,parent,roster);
    const result=await choose({diskId,generation:next.generation,parent,candidate,peers,roster});
    if(!same(receipt(result.cert),next))throw Error('Another disk version won the ballot');
    parent=result.cert;
    publications.push({generation:next.generation,voters:result.persistedBy});
  }
  if(!parent&&initial.generation===0)await commit(initial);
  else parent=await check(initial);
  return {commit,check,publications};
}
