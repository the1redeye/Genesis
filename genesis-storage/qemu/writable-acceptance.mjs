import {openAuthority} from '../../genesis-control/disk-authority.mjs';
// Combined real QEMU Linux acceptance: the guest performs direct block I/O.
// The host writes only a reserved test gate after verified repair.
import {createDisk,readDisk,inspectReplica,httpProvider} from '../disk.mjs';
import {createGenesisDiskMailbox,installGenesisDiskWorkerBridge} from './disk-mailbox.mjs';
const SIZE=1024*1024,FIRST=65536,SECOND=131072,GATE=196608,BLOCK=4096;
const pattern=(m,a)=>Uint8Array.from({length:BLOCK},(_,i)=>(i*m+a)&255);
const first=pattern(31,73),second=pattern(17,91),gate=pattern(7,33);
const eq=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const unique=arr=>new Set(arr).size===arr.length;
function coverage(set,offset,length,start){
  for(let i=Math.max(offset,start);i<Math.min(offset+length,start+BLOCK);i++)set.add(i-start);
}
function require(ok,message){if(!ok)throw Error(message);}
export async function prepareWritableProbe({fetchImpl=globalThis.fetch}={}){
  const response=await fetchImpl('/test-durable-config');
  require(response.ok,'Missing durable provider config');
  const config=await response.json();
  require(config.providers?.length===5&&unique(config.providers.map(p=>p.pid)),'Five distinct durable provider PIDs required');
  const peers=config.providers.map(httpProvider),active=peers.slice(0,3),restored=[peers[2],peers[3],peers[4]];
  const initial=await createDisk('linux-writable-probe',SIZE,active);
  require(config.voters?.length===5&&unique([...config.providers,...config.voters].map(p=>p.pid)),'Distinct voter and storage processes required');
  const authority=await openAuthority(initial,config);
  const report={publications:authority.publications,stage:'boot',initialGeneration:initial.generation,guestWrites:0,guestReads:0,guestFlushes:0,
    firstWriteBytes:0,firstReadBytesAfterLoss:0,secondWriteBytes:0,replicasBefore:3,replicasAfterLoss:null,replicasAfterRepair:null,
    terminatedProviderPids:[],directReadSeqAtLoss:null,directReadSeqAfterLoss:null,guestHeartbeatAtRepair:null,finalGuestHeartbeat:null};
  const writeFirst=new Set(),readAfterLoss=new Set(),writeSecond=new Set();
  let firstFlushes=0,afterRepairFlushes=0,lossReceipt,gateReceipt;
  const mailbox=await createGenesisDiskMailbox({authority,receipt:initial,providers:active,controlGateOffset:GATE,onOperation(e){
    if(e.op==='write'){
      report.guestWrites++;
      if(report.stage==='boot'){coverage(writeFirst,e.offset,e.length,FIRST);report.firstWriteBytes=writeFirst.size;}
      if(report.stage==='after-repair'){coverage(writeSecond,e.offset,e.length,SECOND);report.secondWriteBytes=writeSecond.size;}
    }else if(e.op==='read'){
      report.guestReads++;
      if(report.stage==='degraded'){coverage(readAfterLoss,e.offset,e.length,FIRST);report.firstReadBytesAfterLoss=readAfterLoss.size;}
    }else{
      report.guestFlushes++;
      if(report.stage==='boot'&&writeFirst.size===BLOCK&&e.generation>initial.generation)firstFlushes++;
      if(report.stage==='after-repair'&&writeSecond.size===BLOCK&&gateReceipt&&e.generation>gateReceipt.generation)afterRepairFlushes++;
    }
  }});
  async function verify(receipt,targets,{requireSecond=false,requireGate=false}={}){
    for(const p of targets){
      await inspectReplica(receipt,p);
      require(eq(await readDisk(receipt,FIRST,BLOCK,[p]),first),'Wrong first guest payload from '+p.id);
      require(eq(await readDisk(receipt,SECOND,BLOCK,[p]),requireSecond?second:new Uint8Array(BLOCK)),'Wrong second guest payload from '+p.id);
      require(eq(await readDisk(receipt,GATE,BLOCK,[p]),requireGate?gate:new Uint8Array(BLOCK)),'Wrong test gate from '+p.id);
    }
  }
  function readMarkers(serial){
    const complete=serial.split(/\r?\n/).slice(0,-1);
    const devices=complete.filter(l=>/^GENESIS_DISK_DEVICE_OK major=\d+ minor=\d+$/.test(l)).length;
    const firstWritten=complete.filter(l=>l==='GENESIS_DISK_FIRST_WRITE_OK').length;
    const secondWritten=complete.filter(l=>l==='GENESIS_DISK_SECOND_WRITE_OK').length;
    const seqs=complete.filter(l=>l.startsWith('GENESIS_DISK_FIRST_READ_OK')).map(l=>Number(l.match(/^GENESIS_DISK_FIRST_READ_OK sequence=(\d+)$/)?.[1]));
    require(devices<=1&&(!firstWritten||devices===1)&&firstWritten<=1&&secondWritten<=1&&seqs.every((n,i)=>n===i+1),'Guest disk test restarted or sequence corrupted');
    return {firstWritten,secondWritten,seq:seqs.length};
  }
  return {
    report,uri:mailbox.uri,install:installGenesisDiskWorkerBridge,close:()=>mailbox.close(),
    // Called after the verified Linux ISO boot/repair path completes.
    async advance(serial,heartbeat){
      const markers=readMarkers(serial);
      if(report.stage==='boot'&&markers.firstWritten&&heartbeat>=3){
        require(writeFirst.size===BLOCK&&firstFlushes>0,'Guest first write or flush not observed through driver');
        lossReceipt=mailbox.receipt();require(lossReceipt.generation>initial.generation,'Guest did not publish a new receipt');
        await verify(lossReceipt,active);
        report.beforeLossReceipt=lossReceipt;
        const killed=await fetchImpl('/test-durable-failure',{method:'POST',headers:{'X-Genesis-Test-Control':config.controlToken}});
        require(killed.ok,'Could not terminate durable providers');
        const proof=await killed.json();
        require(proof.terminated?.length===2&&proof.terminated.every((pid,i)=>pid===config.providers[i].pid),'Wrong durable termination proof');
        require(proof.lostVoters?.length===2&&proof.lostVoters.every((pid,i)=>pid===config.voters[i].pid),'Missing voter loss proof');
        report.lostVoters=proof.lostVoters;
        report.recoveredGeneration=(await mailbox.verifyHead()).generation;
        require(report.recoveredGeneration===lossReceipt.generation,'Lost acknowledged version');
        const failed=await Promise.allSettled(active.slice(0,2).map(p=>p.get(lossReceipt.manifest)));
        require(failed.every(r=>r.status==='rejected'),'Dead durable provider still answered');
        await verify(lossReceipt,[peers[2]]);
        const empty=await Promise.allSettled(peers.slice(3).map(p=>p.get(lossReceipt.manifest)));
        require(empty.every(r=>r.status==='rejected'),'Replacement provider already has the committed manifest');
        report.terminatedProviderPids=proof.terminated;report.replicasAfterLoss=1;
        report.directReadSeqAtLoss=markers.seq;report.stage='degraded';return false;
      }
      if(report.stage==='degraded'&&markers.seq>=report.directReadSeqAtLoss+2&&readAfterLoss.size===BLOCK){
        require(mailbox.receipt().manifest===lossReceipt.manifest,'Guest modified disk during degraded phase');
        report.directReadSeqAfterLoss=markers.seq;report.stage='repairing';
        const repaired=await mailbox.repair(restored);require(repaired.manifest===lossReceipt.manifest,'Repair changed disk version');
        await verify(repaired,restored);
        report.replicasAfterRepair=3;
        gateReceipt=await mailbox.writeControlGate(gate);
        report.gateReceipt=gateReceipt;report.stage='after-repair';return false;
      }
      if(report.stage==='after-repair'&&report.guestHeartbeatAtRepair===null){
        // Sample the guest on the first poll after repair and gate publication.
        report.guestHeartbeatAtRepair=heartbeat;return false;
      }
      if(report.stage==='after-repair'&&markers.secondWritten&&heartbeat>=report.guestHeartbeatAtRepair+2){
        require(writeSecond.size===BLOCK&&afterRepairFlushes>0,'Second actual guest write or flush missing');
        const final=await mailbox.verifyHead();
        require(final.generation>gateReceipt.generation,'Guest did not publish after gate');
        await verify(final,restored,{requireSecond:true,requireGate:true});
        const surviving=config.voters.slice(2).map(v=>v.id);
        require(report.publications.length===final.generation+1&&report.publications.every((p,i)=>p.generation===i&&p.voters.length>=3&&unique(p.voters)),'Missing quorum publication');
        require(report.publications.filter(p=>p.generation>lossReceipt.generation).every(p=>p.voters.length===3&&p.voters.every(id=>surviving.includes(id))),'Wrong post-loss quorum');
        report.finalReceipt=final;report.finalGuestHeartbeat=heartbeat;report.stage='passed';return true;
      }
      return report.stage==='passed';
    }
  };
}
