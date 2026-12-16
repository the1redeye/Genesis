// Fresh client process with no saved disk receipt.
import {recoverHead,receiptFromCertificate,httpVoter} from './quorum.mjs';
import {httpProvider,readDisk} from '../genesis-storage/disk.mjs';
process.once('message',async({diskId,roster,voters,providers,offset,length})=>{
  try{
    const cert=await recoverHead(diskId,voters.map(httpVoter),roster);
    const receipt=receiptFromCertificate(cert);
    const data=await readDisk(receipt,offset,length,providers.map(httpProvider));
    process.send({receipt,data:[...data]},()=>process.exit(0));
  }catch(e){process.send({error:String(e)},()=>process.exit(1));}
});
