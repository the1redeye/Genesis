// Genesis V145: same-agent-cluster worker-to-Genesis ISO mailbox.
// A 4-byte atomic status precedes the reply bytes: 0 pending, 1 success,
// -1 failure, -2 caller timed out. Nothing is sent to external network peers
// except through the existing Genesis ISO fabric API.
function createGenesisISOMailbox(iso) {
  if (!Number.isSafeInteger(iso.size) || iso.size <= 0 || iso.size > 64*1024*1024 || iso.size % 512)
    throw Error('Invalid sector-aligned ISO geometry');
  if (typeof window !== 'undefined' && !globalThis.crossOriginIsolated)
    throw Error('QEMU mailbox requires an HTTPS cross-origin-isolated page (COOP/COEP)');
  if (typeof SharedArrayBuffer === 'undefined' || typeof BroadcastChannel === 'undefined')
    throw Error('Shared memory mailbox unavailable');
  const token=Array.from(crypto.getRandomValues(new Uint8Array(16)), x=>x.toString(16).padStart(2,'0')).join('');
  const channel=new BroadcastChannel('genesis-iso-v145:'+token);
  const pending=new Set();
  let closed=false;
  const finish=(flag,status)=>{
    if(Atomics.compareExchange(flag,0,0,status)===0) Atomics.notify(flag,0);
  };
  channel.onmessage=async ({data:m})=>{
    if(!m || !(m.buffer instanceof SharedArrayBuffer) || m.buffer.byteLength<4) return;
    const flag=new Int32Array(m.buffer,0,1);
    if(Atomics.load(flag,0)!==0) return;
    if(closed || m.op!=='read' || !Number.isSafeInteger(m.offset) || !Number.isSafeInteger(m.length) ||
       m.offset<0 || m.length<1 || m.length>1024*1024 || m.offset>iso.size ||
       m.length>iso.size-m.offset || m.buffer.byteLength!==4+m.length || pending.size>=16){
      finish(flag,-1); return;
    }
    pending.add(flag);
    try {
      const data=await iso.pread(m.offset,m.length);
      if(closed || !(data instanceof Uint8Array) || data.length!==m.length) throw Error('Incomplete ISO read');
      if(Atomics.load(flag,0)===0){
        new Uint8Array(m.buffer,4).set(data);
        finish(flag,1);
      }
    } catch { finish(flag,-1); }
    finally { pending.delete(flag); }
  };
  return Object.freeze({
    uri:'genesis-iso://'+token+'/'+iso.size,token,size:iso.size,sha256:iso.sha256,
    close(){if(closed)return;closed=true;channel.close();for(const flag of pending)finish(flag,-1);pending.clear();}
  });
}
