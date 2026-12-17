import assert from 'node:assert/strict';
import {startRamPeers} from './harness.mjs';
import {swapBackend} from './swap.mjs';
import {attachGenesisDiskToWorker,attachVolatileDevice,DISK_COMMAND} from '../genesis-storage/qemu/disk-mailbox.mjs';
const peers=await startRamPeers('http://127.0.0.1:9876');
let device;
try{
  const report={},backend=swapBackend(peers.configs,peers.kill,report);
  device=attachVolatileDevice(backend.size,backend.transfer);
  const token=device.uri.split('/')[2],target=new EventTarget();
  attachGenesisDiskToWorker(target);
  async function io(op,offset,length,data){
    const buffer=new SharedArrayBuffer(length+4),flag=new Int32Array(buffer,0,1);
    if(data)new Uint8Array(buffer,4).set(data);
    target.dispatchEvent(new MessageEvent('message',{data:{cmd:DISK_COMMAND,token,buffer,op,offset,length}}));
    await Atomics.waitAsync(flag,0,0,10000).value;
    assert.equal(flag[0],1,JSON.stringify(report));
    return new Uint8Array(buffer,4).slice();
  }
  const data=crypto.getRandomValues(new Uint8Array(32768));
  await io('write',0,4096,new Uint8Array(4096));
  await io('write',4096,512,data.slice(0,512));
  await io('write',4608,32256,data.slice(512));
  await io('flush',0,0);
  assert.deepEqual(await io('read',4096,32768),data);
  await assert.rejects(backend.verify(''),/Missing Linux/);
  await backend.verify('GENESIS_SWAP_ACTIVE\nGENESIS_SWAP_NONRESIDENT pages=8\nGENESIS_SWAP_RECOVERED pages=8 faults=1\n');
  assert.deepEqual(await io('read',4096,32768),data);
  console.log('SWAP_MAILBOX_SYNTHETIC_MARKERS_PASSED',report);
}finally{device?.close();await peers.close();}
