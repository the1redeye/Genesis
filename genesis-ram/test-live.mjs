// Simulated guest control protocol with real volatile provider processes.
import assert from 'node:assert/strict';
import {startRamPeers} from './harness.mjs';
import {liveProbe} from './live.mjs';
const h=await startRamPeers('http://127.0.0.1:9876');
try{
  const ram=new Uint32Array(new SharedArrayBuffer(9*4096)),report={};
  const probe=liveProbe(h.configs,h.kill,report);
  let serial='GENESIS_RAM_READY pages=8\n';
  function fill(round){
    ram.set(crypto.getRandomValues(new Uint32Array(8192)));
    for(let i=0;i<(round===1?9:8);i++){
      ram.set([0x47525047,0x51bca327,i,round],i*1024);ram[i*1024+1023]=0x92cd33e1^i;
    }
    return ram.slice(0,8192);
  }
  for(let round=1;round<=2;round++){
    const expected=fill(round);
    assert.equal(await probe(ram,serial,round*2),false);
    assert.ok(ram.subarray(0,8192).every(x=>x===0));assert.equal(ram[8196],round*2-1);
    serial+='GENESIS_RAM_EMPTY round='+round+'\n';
    assert.equal(await probe(ram,serial,round*2+1),false);
    assert.deepEqual(ram.slice(0,8192),expected);assert.equal(ram[8196],round*2);
    serial+='GENESIS_RAM_RESTORED round='+round+'\n';
  }
  assert.equal(await probe(ram,serial,6),false);assert.equal(await probe(ram,serial,8),true);
  console.log('RAM_CONTROL_TEST_PASSED',report.ram);
}finally{await h.close();}
