// Interpret only complete guest-emitted lines. A serial fragment, wrong PID,
// restarted heartbeat sequence, or duplicate boot marker is not acceptance.
export function readLinuxProof(serial){
  const lines=serial.split(/\r?\n/).slice(0,-1);
  const boots=lines.filter(l=>l.startsWith('GENESIS_LINUX_USERSPACE_OK'));
  const beats=lines.filter(l=>l.startsWith('GENESIS_LINUX_HEARTBEAT'));
  const match=boots[0]?.match(/^GENESIS_LINUX_USERSPACE_OK arch=x86_64 pid=1 kernel=(\S+)$/);
  // A kernel console message can land on the same serial line after a complete
  // heartbeat. The sequence number still has to be present and contiguous.
  const sequence=beats.map(l=>Number(l.match(/^GENESIS_LINUX_HEARTBEAT sequence=(\d+)(?!\d)/)?.[1]));
  const invalid=lines.some(l=>l.startsWith('GENESIS_LINUX_PROBE_FAILED'))||
    boots.length>1||(boots.length===1&&!match)||(!match&&sequence.length>0)||
    sequence.some((n,i)=>!Number.isSafeInteger(n)||n!==i+1)||
    (beats.length>0&&lines.indexOf(beats[0])<lines.indexOf(boots[0]));
  return {invalid,kernel:match?.[1]??null,marker:match?boots[0]:null,
    heartbeats:sequence.length,ready:!invalid&&!!match&&sequence.length>=3};
}

// The assertions work on the same VM and committed media/session. No local
// image, direct kernel injection, or repaired copy can satisfy the loss proof.
export function requireStorageBootProof(report,fsEntries,{socketMode=false}={}){
  if(fsEntries.some(name=>/\.(iso|img|gz)$|vmlinuz|initrd/i.test(name)))
    throw Error('Genesis mode unexpectedly contains local guest media');
  if(report.replicasBefore!==3||report.replicasAfterLoss!==1||report.readsAfterLoss<1)
    throw Error('Booted without proving post-failover media reads');
  if(report.mailboxFailures!==0||report.reads!==report.mailboxRequests)
    throw Error('Not every guest media request succeeded');
  if(report.readProvidersAfterLoss.length!==1||report.readProvidersAfterLoss[0]!=='provider-2')
    throw Error('Post-loss guest reads were not exclusively from the surviving replica');
  if(socketMode&&new Set(report.terminatedProviderPids).size!==2)
    throw Error('No actual process termination proof');
}

export function requireRepairHeartbeat(proof,before){
  if(proof.invalid||!proof.marker)throw Error('Guest restarted or its heartbeat sequence was corrupted');
  // Require at least two additional heartbeat lines, with no gaps or reset.
  return proof.ready&&proof.heartbeats>=before+2;
}
