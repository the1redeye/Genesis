import assert from 'node:assert/strict';
import {validateTCP} from './pair.mjs';
for(const server of [true,false]){
  const pkt=new Uint8Array(40);
  const v=new DataView(pkt.buffer);
  pkt[0]=0x45;pkt[8]=64;pkt[9]=6;pkt[32]=0x50;
  v.setUint16(2,40);v.setUint32(12,server?0x0a4e0001:0x0a4e0002);
  v.setUint32(16,server?0x0a4e0002:0x0a4e0001);
  v.setUint16(20,server?8082:42000);v.setUint16(22,server?42000:8082);
  let sum=0;
  for(let i=0;i<20;i+=2)sum+=v.getUint16(i);
  v.setUint16(10,~sum);
  validateTCP(pkt,server);
  assert.throws(()=>validateTCP(pkt,!server));
  for(const i of [0,2,6,9,10,12,16,server?20:22,32]){
    const bad=pkt.slice();bad[i]^=i===32?0x50:1;
    assert.throws(()=>validateTCP(bad,server));
  }
}
console.log('GENESIS_PAIR_ROUTE_FILTER_PASSED');
