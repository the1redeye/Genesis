import {createPager,PAGE} from './pages.mjs';
import {httpProvider,sha256} from '../genesis-storage/disk.mjs';
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
async function reject(fn){
  try{await fn();}catch{return;}
  throw Error('Unexpected success');
}
// A fixed one-WASM-page window. Real i32.store and i32.load instructions.
function windowModule(){
  const bytes=Uint8Array.from([
    0,97,115,109,1,0,0,0,1,11,2,96,2,127,127,0,96,1,127,1,127,
    3,3,2,0,1,5,4,1,1,1,1,
    7,19,3,3,109,101,109,2,0,3,112,117,116,0,0,3,103,101,116,0,1,
    10,19,2,9,0,32,0,32,1,54,2,0,11,7,0,32,0,40,2,0,11
  ]);
  return new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
}
export async function exercise(config,kill,providers=null){
  const peers=providers??config.map(httpProvider),pager=createPager(peers.slice(0,5),32);
  const {mem,put,get}=windowModule(),window=new Uint8Array(mem.buffer);
  const expected=[],count=32;
  check(window.length===65536,'Unexpected WASM capacity');
  for(let n=0;n<count;n++){
    crypto.getRandomValues(window.subarray(0,PAGE));put(0,n+100);put(PAGE-4,n+200);
    expected.push(await sha256(window.subarray(0,PAGE)));
    const staged=pager.write(n,window.subarray(0,PAGE));window.fill(0);
    check(await staged===1,'Wrong initial version');
  }
  async function scan(){
    for(let n=count-1;n>=0;n--){
      window.fill(0);window.set(await pager.read(n));
      check(get(0)===n+100&&get(PAGE-4)===n+200,'Wrong WASM data');
      check(await sha256(window.subarray(0,PAGE))===expected[n],'Wrong restored bytes');
    }
    window.fill(0);
  }
  check(window.every(x=>!x),'Dirty window');
  const lost=await kill([0,1]);
  check(lost.length===2&&lost.every((pid,i)=>pid===(config[i].sessionId??config[i].pid)),'Wrong processes lost');
  await scan();
  await reject(()=>pager.write(0,new Uint8Array(PAGE)));
  check(await sha256(await pager.read(0))===expected[0],'Failed write changed page');
  const next=[peers[5],peers[6],...peers.slice(2,5)];
  check(await pager.repair(next)===count,'Incomplete repair');
  crypto.getRandomValues(window.subarray(0,PAGE));put(0,100);put(PAGE-4,200);
  expected[0]=await sha256(window.subarray(0,PAGE));
  check(await pager.write(0,window.subarray(0,PAGE))===2,"Failed post-repair write");window.fill(0);
  // Remove two more original providers. Every read now needs both replacements.
  const lostAgain=await kill([2,3]);
  check(lostAgain.length===2&&lostAgain.every((pid,i)=>pid===(config[i+2].sessionId??config[i+2].pid)),'Second loss not confirmed');
  await scan();
  await kill([4]);await reject(()=>pager.read(0));
  return {pages:count,verifiedBytesPerScan:count*PAGE,wasmBytes:window.length,firstLoss:lost,
    restoredPeers:2,secondLoss:lostAgain,verifiedScans:2,thirdLossRejected:true,physicalHosts:1,qemuIntegrated:false};
}
