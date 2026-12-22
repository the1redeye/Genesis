function assert(x,m){if(!x)throw Error(m);}
function b64(a){return btoa(String.fromCharCode(...a));}function un64(s,max=20000){assert(typeof s==='string'&&s.length<max,'oversized payload');return Uint8Array.from(atob(s),c=>c.charCodeAt(0));}
async function digest(a){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',a)),x=>x.toString(16).padStart(2,'0')).join('');}
const int=(x,lo,hi,label)=>{assert(Number.isSafeInteger(x)&&x>=lo&&x<=hi,'invalid '+label);return x;};
const ISO_MAX=64*1024*1024, ISO_CHUNK=12288, ISO_TARGET=3;
function isoHash(h){assert(typeof h==='string'&&/^[a-f0-9]{64}$/.test(h),'pinned ISO SHA-256 required');return h;}
function isoSize(n){return int(n,1,ISO_MAX,'ISO bytes');}
class BootCache{
 constructor(){this.enabled=false;this.ready=null;this.pending=null;}
 enable(on){this.enabled=!!on;if(!on){this.ready=null;this.pending=null;}}
 info(h){isoHash(h);return {enabled:this.enabled,bytes:this.ready?.hash===h?this.ready.data.length:0,occupied:!!this.ready&&this.ready.hash!==h};}
 async install(h,bytes){isoHash(h);isoSize(bytes.length);assert(this.enabled,'ISO cache disabled');assert(!this.ready||this.ready.hash===h,'ISO cache occupied by another image');assert(await digest(bytes)===h,'ISO SHA-256 mismatch');assert(this.enabled,'ISO cache disabled during verification');this.ready={hash:h,data:bytes.slice()};this.pending=null;return bytes.length;}
 begin(h,n,token){isoHash(h);isoSize(n);assert(this.enabled,'ISO cache disabled');assert(typeof token==='string'&&token.length<=80,'invalid transfer token');if(this.ready?.hash===h)return {complete:true};assert(!this.ready,'ISO cache occupied');if(this.pending&&Date.now()-this.pending.at<120000){assert(this.pending.token===token,'ISO transfer already active');return {complete:false,offset:this.pending.offset};}this.pending={h,token,data:new Uint8Array(n),offset:0,at:Date.now()};return {complete:false,offset:0};}
 chunk(h,token,offset,bytes){const p=this.pending;assert(p&&p.h===h&&p.token===token,'no matching ISO transfer');assert(offset===p.offset&&bytes.length>0&&bytes.length<=ISO_CHUNK&&offset+bytes.length<=p.data.length,'invalid ISO chunk');p.data.set(bytes,offset);p.offset+=bytes.length;p.at=Date.now();return p.offset;}
 async finish(h,token){const p=this.pending;assert(p&&p.h===h&&p.token===token&&p.offset===p.data.length,'incomplete ISO transfer');try{assert(await digest(p.data)===h,'ISO SHA-256 mismatch');assert(this.enabled&&this.pending===p,'ISO transfer canceled');this.ready={hash:h,data:p.data};return p.data.length;}finally{if(this.pending===p)this.pending=null;}}
 read(h,offset,count){isoHash(h);assert(this.ready?.hash===h,'verified ISO unavailable');int(offset,0,this.ready.data.length-1,'ISO offset');int(count,1,ISO_CHUNK,'ISO read length');return this.ready.data.slice(offset,Math.min(offset+count,this.ready.data.length));}
 async handle(op,p){if(op==='isoInfo')return this.info(p.hash);if(op==='isoRead')return b64(this.read(p.hash,p.offset,p.count));if(op==='isoBegin')return this.begin(p.hash,p.size,p.token);if(op==='isoChunk')return this.chunk(p.hash,p.token,p.offset,un64(p.bytes));if(op==='isoFinish')return this.finish(p.hash,p.token);if(op==='isoAbort'){if(this.pending?.token===p.token)this.pending=null;return true;}throw Error('unknown ISO operation');}
}
async function isoInventory(nodes,h){isoHash(h);const live=nodes.filter(n=>n.live());const result=await Promise.allSettled(live.map(n=>n.call('isoInfo',{hash:h})));return live.flatMap((n,i)=>result[i].status==='fulfilled'?[{node:n,...result[i].value}]:[]);}
async function readBoot(nodes,h,offset,count){const inventory=await isoInventory(nodes,h);for(const r of inventory.filter(r=>r.bytes>offset)){try{const bytes=un64(await r.node.call('isoRead',{hash:h,offset,count}));assert(bytes.length===Math.min(count,r.bytes-offset),'truncated boot block');return bytes;}catch{}}throw Error('no verified boot media copy reachable');}
async function repairBoot(nodes,h,target=ISO_TARGET,onProgress){
 if(typeof target==='function'){onProgress=target;target=ISO_TARGET;}
 else if(target&&typeof target==='object'){onProgress=target.onProgress||onProgress;target=target.target??ISO_TARGET;}
 const yieldTick=()=>new Promise(r=>setTimeout(r,0));
 let inventory=await isoInventory(nodes,h);const copies=inventory.filter(x=>x.bytes>0);
 assert(copies.length,'no verified boot source; import ISO first');const size=copies[0].bytes;
 for(const dst of inventory.filter(x=>x.enabled&&!x.occupied&&!x.bytes)){
  if(copies.length>=target)break;const token=crypto.randomUUID();
  try{
   const start=await dst.node.call('isoBegin',{hash:h,size,token});
   if(!start.complete){
    let chunks=0;
    for(let offset=start.offset;offset<size;){
     let bytes=null;
     for(const src of copies){
      try{const a=un64(await src.node.call('isoRead',{hash:h,offset,count:Math.min(ISO_CHUNK,size-offset)}));assert(a.length===Math.min(ISO_CHUNK,size-offset),'bad source block');bytes=a;break;}catch{}
     }
     assert(bytes,'all ISO sources lost');
     const next=await dst.node.call('isoChunk',{hash:h,token,offset,bytes:b64(bytes)});
     assert(next===offset+bytes.length,'bad transfer acknowledgement');offset=next;chunks++;
     // Yield so the guest can keep executing while replicas refill.
     if(chunks%8===0){
      onProgress?.({phase:'copy',dst:dst.id||dst.node?.id,offset,size,ready:copies.length,target});
      await yieldTick();
     }
    }
    assert(await dst.node.call('isoFinish',{hash:h,token})===size,'ISO verification failed');
   }
   copies.push({...dst,bytes:size});
   onProgress?.({phase:'replica-ready',dst:dst.id||dst.node?.id,ready:copies.length,target,size});
   await yieldTick();
  }catch{await dst.node.call('isoAbort',{token}).catch(()=>{});}
 }
 inventory=await isoInventory(nodes,h);const ready=inventory.filter(x=>x.bytes===size).length;
 onProgress?.({phase:'done',ready,target,size});
 return {ready,target,size,degraded:ready<target};
}



// Genesis V144: bounded, read-only ISO block interface for a future QEMU Wasm backend.
function createV144ISO({describe,read}) {
  const chunk=12288, maxRead=1024*1024;
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  return Object.freeze({
    async open(id) {
      const info=await describe(id);
      check(Number.isSafeInteger(info.size)&&info.size>0&&info.size<=64*1024*1024,'No verified ISO copy reachable');
      check(/^[a-f0-9]{64}$/.test(info.sha256),'Missing committed ISO digest');
      const size=info.size, hash=info.sha256;
      return Object.freeze({id,size,sha256:hash,readOnly:true,replicas:info.ready,
        async pread(offset,length) {
          check(Number.isSafeInteger(offset)&&Number.isSafeInteger(length)&&offset>=0&&length>=0&&length<=maxRead&&offset<=size&&length<=size-offset,'ISO read outside bounds');
          const out=new Uint8Array(length);
          for(let n=0;n<length;) {
            const count=Math.min(chunk,length-n),bytes=await read(id,hash,offset+n,count);
            check(bytes instanceof Uint8Array&&bytes.length===count,'Incomplete ISO read');
            out.set(bytes,n);n+=count;
          }
          return out;
        }
      });
    }
  });
}
// One dedicated MessagePort per QEMU worker, bound to a single committed machine.
// No browser or guest authority to change the backing machine ID through this port.
function v144ServeISO(port,iso) {
  let closed=false, pending=false;
  port.onmessage=async ({data:m})=>{
    if(closed||!m||!Number.isSafeInteger(m.seq))return;
    if(pending){port.postMessage({seq:m.seq,error:'Concurrent ISO request rejected'});return;}
    pending=true;
    try {
      if(m.op==='info')port.postMessage({seq:m.seq,size:iso.size,sha256:iso.sha256,readOnly:true});
      else if(m.op==='pread'){
        const bytes=await iso.pread(m.offset,m.length);
        if(!closed)port.postMessage({seq:m.seq,bytes},[bytes.buffer]);
      }else throw Error('Read-only ISO: unsupported operation');
    }catch(e){if(!closed)port.postMessage({seq:m.seq,error:String(e.message||e)});}
    finally{pending=false;}
  };
  port.start();
  return ()=>{closed=true;port.close();};
}

// Import into the actual QEMU execution worker, not the UI thread.
// This is the JS side of the QEMU block-driver ABI; no QEMU build is bundled.
function createGenesisISOClient(port,timeoutMs=30000) {
  let seq=0,pending=null,closed=false;
  function fail(message){if(!pending)return;const p=pending;pending=null;clearTimeout(p.timer);p.reject(Error(message));}
  port.onmessage=({data:m})=>{if(!pending||!m||m.seq!==pending.seq)return;const p=pending;pending=null;clearTimeout(p.timer);m.error?p.reject(Error(m.error)):p.resolve(m);};
  port.start();
  function call(op,args={}){if(closed||pending)return Promise.reject(Error('ISO port closed or busy'));return new Promise((resolve,reject)=>{const id=++seq;pending={seq:id,resolve,reject,timer:setTimeout(()=>fail('ISO request timed out'),timeoutMs)};try{port.postMessage({seq:id,op,...args});}catch(e){fail(e.message);}});}
  return Object.freeze({info:()=>call('info'),async pread(offset,length){const r=await call('pread',{offset,length});if(!(r.bytes instanceof Uint8Array)||r.bytes.length!==length)throw Error('Invalid ISO response');return r.bytes;},close(){closed=true;fail('ISO port closed');port.close();}});
}

async function v144SelfTest(){
 const bytes=new Uint8Array(65536);for(let i=0;i<bytes.length;i++)bytes[i]=(i*17+3)&255;bytes.set([1,67,68,48,48,49,1],32768);const hash=await digest(bytes),checks=[];
 const check=(ok,name)=>{assert(ok,name);checks.push(name);};const nodes=Array.from({length:5},(_,i)=>{const cache=new BootCache();cache.enable(true);return {id:'iso-test-'+i,up:true,cache,live(){return this.up;},call(op,p){assert(this.up,'provider offline');return this.cache.handle(op,p);}};});
 const reject=async(fn,label)=>{let failed=false;try{await fn();}catch{failed=true;}check(failed,label);};
 await reject(()=>nodes[0].cache.install('0'.repeat(64),bytes),'reject incorrect ISO hash');await nodes[0].cache.install(hash,bytes);
 const initial=await repairBoot(nodes,hash);check(initial.ready===3,'three verified Genesis media replicas');
 const api=createV144ISO({describe:async()=>{const x=await isoInventory(nodes,hash);const ready=x.filter(n=>n.bytes>0);return {ready:ready.length,size:ready[0]?.bytes||0,sha256:hash};},read:(_id,h,o,n)=>readBoot(nodes,h,o,n)});
 const iso=await api.open('test-machine');check(iso.size===bytes.length&&iso.sha256===hash,'correct geometry and identity');
 const channel=new MessageChannel(),stop=v144ServeISO(channel.port1,iso),client=createGenesisISOClient(channel.port2);
 try{check((await client.info()).readOnly,'worker-facing read-only protocol');const a=await client.pread(123,30000);check(await digest(a)===await digest(bytes.slice(123,30123)),'multi-chunk unaligned read through port');nodes[0].up=false;nodes[1].up=false;const b=await client.pread(32768,2048);check(String.fromCharCode(...b.slice(1,6))==='CD001','ISO descriptor read after loss of two media providers');const recovered=await repairBoot(nodes,hash);check(recovered.ready===3,'rebuild three media replicas from survivor');await reject(()=>client.pread(bytes.length-1,2),'reject out-of-bounds read');await reject(()=>client.pread(-1,1),'reject negative offset');nodes[2].up=false;nodes[3].up=false;nodes[4].up=false;await reject(()=>client.pread(0,512),'fail closed when all copies lost');nodes[4].up=true;check(await digest(await client.pread(0,512))===await digest(bytes.slice(0,512)),'same open interface resumes after provider returns');}finally{client.close();stop();}
 return {passed:checks.length,checks,environment:'isolated in-process providers; synthetic ISO descriptor fixture, not a bootable OS'};
}

v144SelfTest().then(r=>{r.environment+="; Node "+process.version+" MessageChannel";r.browserFullPage="not tested in this run";require("fs").writeFileSync(require("path").join(__dirname,"validation.json"),JSON.stringify(r,null,2));console.log(r)}).catch(e=>{console.error(e);process.exitCode=1});
