import {answer,connectPool} from '../genesis-rtc/transport.mjs';
import {capacityStore} from '../genesis-ram/capacity.mjs';
const ui=id=>document.getElementById(id);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
import {exerciseRecovery} from './recovery.mjs';
const automatic=location.hash.startsWith('#recovery-');
const key=location.hash.slice(automatic?10:1);
history.replaceState(null,'','/');
const match=/^(owner-([127])|peer)-([\w-]{32})$/.exec(key);
const require=(ok,msg)=>{if(!ok)throw Error(msg);};
function status(message,percent){
  ui('status').textContent=message;
  if(percent!==undefined)ui('meter').value=percent;
}
async function signal(index,description){
  const until=Date.now()+180000;
  let failures=0;
  do{
    let result;
    try{
      const response=await fetch('/signal',{method:'POST',headers:{Authorization:'Bearer '+match[3]},
      body:JSON.stringify({index,description}),signal:AbortSignal.timeout(10000)});
    require(response.ok,'Signalling failed ('+response.status+'). Restart the lab for fresh links.');
      result=await response.json();
      failures=0;
    }catch(error){
      if(!(error instanceof TypeError||error.name==='TimeoutError')||++failures>3)throw error;
      await sleep(300*failures);
      continue;
    }
    if(result.description){position=result.index;total=result.count;return result.description;}
    description=undefined;
    await sleep(500);
  }while(Date.now()<until);
  throw Error('Pairing timed out. Restart the lab for fresh links.');
}
let provider,position,total;
async function serve(){
  ui('role').textContent='Memory provider';
  status('Waiting for the owner. Keep this page open.');
  provider=await answer(await signal());
  await signal(undefined,provider.description);
  ui('role').textContent='Memory provider '+(position+1);
  const timer=setInterval(()=>{
    const s=provider.stats;
    if(total===7){
      const removable=position<4;
      status((s.slots||0)+' slots stored · '+s.slotReads+' read. '+
        (removable?'Disconnect only when the owner asks for this number.':'Keep this provider connected.'));
      ui('leave').hidden=!removable;
      return;
    }
    status(s.slotReads>=8192?'All 4,096 slots served. Disconnect now when prompted on the owner.':
      'Connected · '+(s.slots||0)+' slots stored · '+s.slotReads+' read',Math.min(100,100*s.slotReads/8192));
    ui('leave').hidden=s.slotReads<8192;
  },300);
  ui('leave').onclick=()=>{
    clearInterval(timer);provider.close();provider=null;ui('leave').hidden=true;
    status('Disconnected. Check the result on the owner.',100);
  };
}
async function run(count){
  const local=new Map(),ids=Array.from({length:7},()=>crypto.randomUUID());
  ui('role').textContent='Memory owner';
  status('Waiting for '+count+' provider '+(count===1?'link':'links')+' to open.');
  let pool;
  async function awaitLoss(peer){
    const until=Date.now()+180000;
    while(await peer.ping()){
      require(Date.now()<until,'Provider still connected after three minutes');
      await sleep(500);
    }
  }
  try{
    pool=await connectPool(ids,async(id,offer)=>{
      const i=ids.indexOf(id);
      if(i<count)return signal(i,offer);
      const peer=await answer(offer);local.set(i,peer);return peer.description;
    },async indices=>{
      if(count===7){
        status('Disconnect providers '+indices.map(i=>i+1).join(' and ')+' now. Keep the rest connected.',indices[0]===2?25:75);
        document.body.dataset.stage=indices[0]===2?'first-loss':'disconnect';
        await Promise.all(indices.map(i=>awaitLoss(pool.peers[i])));
      }else for(const i of indices)local.get(i).close();
      return indices.map(i=>ids[i]);
    });
    const report={},p=pool.peers;
    if(automatic&&count===7){
      const result=await exerciseRecovery(p,status);
      ui('result').textContent=JSON.stringify(result,null,2);
      status('Recovered two failed reads and rejected a read below quorum.',100);
      document.body.dataset.stage='passed';
      return;
    }
    document.body.dataset.stage='writing';
    const store=capacityStore(p.slice(0,5),report,{threshold:4096,minimum:4096,
      spares:p.slice(5),kill:()=>pool.kill([2,3])});
    for(let i=0;i<256;i++){
      if(i%8===0)status('Writing 16 MiB across five providers…',i/10);
      await store.write(1+i*16,crypto.getRandomValues(new Uint8Array(65536)));
    }
    for(let i=0;i<256;i++){
      if(i%8===0)status('Recovering from three survivors, checking page hashes…',26+i/10);
      await store.read(1+i*16,16);
    }
    status('Rebuilding on two spare providers…',53);
    await store.finishRepair();
    const proof=report.capacity;
    require(proof.degradedReads===4096&&proof.verifiedWithSpares===4096,'Incomplete repair');
    const linked=p.slice(0,Math.min(2,count));
    require(linked.every(x=>x.stats.slotReads>=8192&&x.stats.slotWrites===4096),'Missing provider traffic');
    if(count===7){
      require([2,3].every(i=>p[i].stats.slotWrites===4096),'Missing first pair');
      require([5,6].every(i=>p[i].stats.slotReads===4096&&p[i].stats.slotWrites===4096),'Missing spares');
      await pool.kill([0,1]);
    }else{
      require((await Promise.all(linked.map(x=>x.ping()))).every(Boolean),'Provider left before repair completed');
      for(let i=count;i<2;i++){local.get(i).close();await p[i].disconnected();}
      status('Repair verified. Tap Disconnect provider on each linked device now.',75);
      document.body.dataset.stage='disconnect';
      await Promise.all(linked.map(async peer=>{await awaitLoss(peer);await peer.disconnected();}));
    }
    const remaining=[p[4],p[5],p[6]],before=remaining.map(x=>x.stats.slotReads);
    for(let i=0;i<256;i++){
      if(i%8===0)status('Verifying all pages with both spares after disconnect…',75+i/11);
      await store.read(1+i*16,16);
    }
    require(remaining.every((x,i)=>x.stats.slotReads-before[i]===4096),'Incomplete final scan');
    const result={linkedProviders:count,localProviders:7-count,physicalDevices:'unverified',
      pageBytes:4096,verifiedBeforeRepair:proof.degradedReads,verifiedWithSpares:proof.verifiedWithSpares,
      verifiedAfterDisconnect:4096,linuxGuest:false};
    status('Passed. All 16 MiB verified after both rounds of loss.',100);
    ui('result').textContent=JSON.stringify(result,null,2);
    ui('copy').hidden=false;
    ui('copy').onclick=async()=>{await navigator.clipboard.writeText(ui('result').textContent);ui('copy').textContent='Copied';};
    document.body.dataset.stage='passed';
  }finally{pool?.close();for(const peer of local.values())peer.close();}
}
try{
  require(match,'Open a private link from the lab server.');
  require(isSecureContext,'A trusted HTTPS connection is required.');
  if(match[1]==='peer')await serve();else await run(Number(match[2]));
}catch(error){
  provider?.close();status('Stopped. '+error.message,0);document.body.dataset.stage='failed';
}
// Aggregated in-page counters only. The test reads these after cutting links.
export function snapshot(){return {...provider.stats};}
