// Fast harness regression: runs the actual acceptance script with a mocked
// QEMU module, real in-process replica implementation and synthetic console.
// It is not evidence of QEMU, Linux, WASM, or socket execution.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createHash,webcrypto} from 'node:crypto';
import * as proof from './boot-proof.mjs';
import {cpuMemory,receipt} from './hardware.mjs';
const kernel='6.12.11-tinycore64';
const marker='GENESIS_LINUX_USERSPACE_OK arch=x86_64 pid=1 kernel='+kernel+'\r\n';
const serial=n=>marker+Array.from({length:n},(_,i)=>'GENESIS_LINUX_HEARTBEAT sequence='+(i+1)+'\r\n').join('');
let checks=0;
function check(ok,label){assert.ok(ok,label);checks++;console.log('PASS:',label);}
check(proof.readLinuxProof(serial(3)).ready,'three consecutive complete PID-1 heartbeats accepted');
check(!proof.readLinuxProof(serial(2)).ready,'two heartbeats not accepted');
check(!proof.readLinuxProof(serial(3).trimEnd()).ready,'partial third line not accepted');
check(proof.readLinuxProof(serial(3).replace('pid=1','pid=2')).invalid,'wrong guest PID rejected');
check(proof.readLinuxProof(serial(3).replace('x86_64','i686')).invalid,'wrong guest architecture rejected');
check(proof.readLinuxProof(serial(3)+serial(3)).invalid,'guest reboot rejected');
check(proof.readLinuxProof(serial(3).replace('sequence=2','sequence=4')).invalid,'skipped heartbeat rejected');
check(proof.readLinuxProof(serial(3).replace('sequence=2\r\n','sequence=2clocksource: timekeeping watchdog\r\n')).ready,'kernel text after a complete heartbeat does not erase that heartbeat');
check(proof.readLinuxProof(serial(3).replace('sequence=2\r\n','sequence=\r\n')).invalid,'heartbeat without a sequence number rejected');
check(proof.readLinuxProof(serial(3)+'GENESIS_LINUX_PROBE_FAILED\n').invalid,'guest failure rejected');
check(!proof.requireRepairHeartbeat(proof.readLinuxProof(serial(5)),4),'one later heartbeat does not prove continuity');
check(proof.requireRepairHeartbeat(proof.readLinuxProof(serial(6)),4),'two later heartbeats prove continuity across repair sample');
const good={replicasBefore:3,replicasAfterLoss:1,readsAfterLoss:4,mailboxFailures:0,reads:5,mailboxRequests:5,readProvidersAfterLoss:['provider-2'],terminatedProviderPids:[101,102]};
proof.requireStorageBootProof(good,['rom','genesis-debug.log'],{socketMode:true});
check(true,'valid post-loss storage proof accepted');
for(const [label,report,fs] of [
  ['local ISO',{...good},['genesis-linux.iso']],
  ['direct kernel',{...good},['vmlinuz64']],
  ['no failover reads',{...good,readsAfterLoss:0},[]],
  ['failed requests',{...good,mailboxFailures:1},[]],
  ['wrong source',{...good,readProvidersAfterLoss:['provider-0']},[]],
  ['no actual kills',{...good,terminatedProviderPids:[101,101]},[]]
]){
  assert.throws(()=>proof.requireStorageBootProof(report,fs,{socketMode:true}));check(true,label+' rejected');
}
const fixture=readFileSync(new URL('./fabric-fixture.js',import.meta.url),'utf8');
const script=readFileSync(new URL('./run-boot.mjs',import.meta.url),'utf8')
  .replace(/^import .*;$/gm,'')
  .replace("await import('/vendor/xterm.js')","({})")
  .replace("await import('/vendor/xterm-pty.js')","({})");
async function run({linux,local}){
  const data=new Uint8Array(4096).fill(42),hash=createHash('sha256').update(data).digest('hex');
  const files=new Map(),win={addEventListener(){}};
  let media,beats=0,launches=0,closed=false;
  const ctx=vm.createContext({window:win,document:{querySelector:()=>({})},
    location:{search:'?providers='+(local?'local-control':'in-process')+'&guest='+(linux?'linux':'bios'),origin:'http://test'},
    crossOriginIsolated:true,Uint8Array,ArrayBuffer,URLSearchParams,crypto:webcrypto,btoa,atob,
    performance,setTimeout:f=>setTimeout(f,1),console,
    Terminal:class {open(){}loadAddon(){}},openpty:()=>({master:{},slave:{onSignal(){}}}),
    fetch:async url=>({ok:true,arrayBuffer:async()=>data.buffer,json:async()=>({iso_bytes:data.length,iso_sha256:hash,native_control_passed:true,source_sha256:'774a47b91d1dc8a20fbd8b9b7570aaa3e770752a79f91220a6b85cc654e82ad6',kernel})}),
    ...proof,cpuMemory,receipt,installGenesisISOWorkerBridge:()=>()=>{},
    createGenesisISOMailbox:backing=>{media=backing;return {uri:'genesis-iso://mock/4096',close(){closed=true;}};},
    createQEMU:async options=>{
      launches++;
      assert.ok(!options.arguments.includes('-kernel')&&!options.arguments.includes('-initrd'));
      assert.ok(options.arguments.includes(linux?'256M':'64M'));
      const FS={mkdir(){},writeFile:(name,bytes)=>files.set(name,bytes),
        readdir:()=>[...files.keys()].map(s=>s.split('/')[1]),
        readFile:name=>name==='/genesis-debug.log'?(linux?serial(++beats):'GENESIS_V146_BOOTED\n'):''};
      options.preRun[0]({FS});
      if(!local){
        assert.ok(options.arguments.at(-1).includes('file.driver=genesis-iso'));
        for(let i=0;i<5;i++)assert.deepEqual(await media.pread(i*512,512),data.slice(i*512,i*512+512));
      }else assert.ok(files.has('/'+(linux?'genesis-linux.iso':'probe.iso')));
      return {FS};
    }
  });
  vm.runInContext(fixture,ctx);
  await vm.runInContext('(async()=>{'+script+'})()',ctx);
  const r=win.genesisBootReport;
  assert.equal(r.stage,'passed',JSON.stringify(r));
  assert.equal(r.guestBootObserved,true);
  assert.equal(r.linuxBooted,linux);assert.equal(launches,1);
  if(!local){
    assert.ok(closed);assert.equal(r.isoSha256,hash);
    assert.equal(r.replicasAfterLoss,1);assert.equal(r.replicasAfterRepair,3);
    assert.equal(r.readsAfterLoss,4);assert.equal(r.readBytesAfterLoss,2048);
    if(linux)assert.ok(r.heartbeatAfterRepair>=r.heartbeatAtRepairCompletion+2);
  }
  check(true,'actual acceptance script '+(linux?'Linux':'BIOS')+' '+(local?'local':'Genesis')+' completes with mocked QEMU and '+(local?'local control':'real in-process repair'));
}
for(const linux of [false,true])for(const local of [false,true])await run({linux,local});
console.log('MOCK_QEMU_BOOT_PROOF_REGRESSION',checks,'passed (no actual guest execution)');
