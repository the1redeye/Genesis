import assert from 'node:assert/strict';
import {packet,validate,pacer,SIZE} from './ip.mjs';
const p=packet();
assert.equal(validate(p),0);
for(const i of [0,2,6,9,10,12,16,20,22,24,26,29,45,511]){
  const bad=p.slice();bad[i]^=1;assert.throws(()=>validate(bad));
}
assert.throws(()=>validate(p.subarray(1)));
let now=0;
const times=[],sender={readyState:'open',bufferedAmount:0,send(){times.push(now);}};
const send=pacer(()=>now,async ms=>{now+=ms;});
await send(sender,p);
const waiting=send(sender,p);
await assert.rejects(send(sender,p),/overlapping/);
await waiting;
now+=9000;
await send(sender,p);await send(sender,p);
assert.deepEqual(times,[0,500,9500,10000]);
sender.bufferedAmount=SIZE+1;
await assert.rejects(send(sender,p),/Backpressure/);
console.log('GENESIS_PRIVATE_IP_AND_PACING_PASSED');
