// Independent process: no retained receipt or previous proposer identity.
import {head,choose,receipt,httpVoter} from './ballot.mjs';
import {httpProvider,readDisk} from '../genesis-storage/disk.mjs';
process.once('message',async({diskId,roster,voters,providers,offset,length})=>{
  try{
    const peers=voters.map(httpVoter);
    let cert=await head(diskId,peers,roster);
    // Recover the next slot if a former caller stopped before publishing.
    const result=await choose({diskId,generation:cert?cert.proposal.generation+1:0,parent:cert,peers,roster});
    if(result)cert=result.cert;
    if(!cert)throw Error('No chosen disk');
    const r=receipt(cert),data=await readDisk(r,offset,length,providers.map(httpProvider));
    process.send({receipt:r,data:[...data],recoveredUnpublished:!!result},()=>process.exit(0));
  }catch(e){process.send({error:String(e)},()=>process.exit(1));}
});
