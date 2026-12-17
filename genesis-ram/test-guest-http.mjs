import {guestHTTP} from './guest-http.mjs';
import assert from 'node:assert/strict';
const memory=new Uint32Array(new SharedArrayBuffer(4096));
const bytes=new Uint8Array(memory.buffer,32,1024);
memory[4]=4;
const call=guestHTTP(memory,37,'lab');
const key='ba'.repeat(16);
const answer=(requests,challenge=key,badLength=false)=>{
  const body=JSON.stringify({requests,challenge,port:8080,service:'genesis-linux',pid:37,kernel:'lab'});
  const data=new TextEncoder().encode('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: '+
    (badLength?0:body.length)+'\r\nConnection: close\r\n\r\n'+body);
  bytes.set(data);memory[6]=data.length;Atomics.store(memory,5,2);
};
await assert.rejects(call('bad'),/Invalid/);
let result=call(key);
assert.equal(memory[5],1);
assert.equal(new TextDecoder().decode(bytes.slice(0,32)),key);
await assert.rejects(call(key),/busy/);
answer(2);
assert.equal((await result).requests,2);
result=call(key);answer(2);await assert.rejects(result,/verification/);
result=call(key);answer(3,'aa'.repeat(16));await assert.rejects(result,/verification/);
result=call(key);answer(3,key,true);await assert.rejects(result,/framing/);
result=call(key);answer(3);assert.equal((await result).requests,3);
console.log('GENESIS_GUEST_HTTP_GATEWAY_PASSED');
