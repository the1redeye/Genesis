const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const files=new Map(['genesis-rtc/peer.html','genesis-rtc/transport.mjs','genesis-ram/pages.mjs',
 'genesis-ram/exercise.mjs','genesis-ram/swap.mjs','genesis-ram/capacity.mjs','genesis-storage/disk.mjs'].map(f=>['/'+f,fs.readFileSync(path.join(__dirname,'..',f))]));
let unexpected=0;
const server=http.createServer((req,res)=>{
  if(!files.has(req.url)||req.method!=='GET'){
    if(req.url!=='/favicon.ico')unexpected++;
    res.writeHead(404);return res.end();
  }
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
  res.setHeader('Content-Type',req.url.endsWith('.html')?'text/html':'text/javascript');
  res.end(files.get(req.url));
});
(async()=>{
  let browser,pool;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined});
    const owner=await browser.newPage();
    const {installPool}=await import('./harness.mjs');
    pool=await installPool(browser,owner,origin);
    await owner.goto(origin+'/genesis-rtc/peer.html');
    const result=await owner.evaluate(async()=>{
      const {connectPool}=await import('./transport.mjs');
      const {exercise}=await import('/genesis-ram/exercise.mjs');
      const ids=await window.rtcIds();
      const pool=await connectPool(ids,window.rtcSignal,window.rtcDrop);
      const proof=await exercise(ids.map(sessionId=>({sessionId})),pool.kill,pool.peers);
      return {proof,stats:pool.stats};
    });
    await pool.verify(result.stats,5);
    assert.equal(unexpected,0);assert.equal(result.proof.verifiedScans,2);
    console.log('GENESIS_RTC_RAM_PASSED',JSON.stringify(result));
    await pool.close();
    for(const interrupt of [false,true]){
      const client=await browser.newPage();
      pool=await installPool(browser,client,origin,'swapRtc',interrupt?4096:0);
      await client.goto(origin+'/genesis-rtc/peer.html');
      const swap=await client.evaluate(async interrupt=>{
        const {connectPool}=await import('./transport.mjs');
        const {swapBackend}=await import('/genesis-ram/swap.mjs');
        const pool=await connectPool(await swapRtcIds(),swapRtcSignal,swapRtcDrop);
        const report={},backend=swapBackend(pool.peers,pool.kill,report,interrupt?'inflight':'read');
        const random=n=>crypto.getRandomValues(new Uint8Array(n));
        const write=(n,b)=>backend.transfer('write',4096*n,b.length,b);
        async function verify(n,b){
          const data=await backend.transfer('read',4096*n,b.length);
          if(!data.every((x,i)=>x===b[i]))throw Error('Swap byte mismatch');
        }
        const small=random(32768);
        await write(0,random(4096));await write(1,small);await verify(1,small);
        const batches=Array.from({length:256},()=>random(65536));
        for(const [i,data] of batches.entries())await write(1+i*16,data);
        if(interrupt){
          batches[0]=random(65536);
          await write(1,batches[0]);
          const extra=random(65536);
          await write(4097,extra);await verify(4097,extra);
        }
        for(const [i,data] of batches.entries())await verify(1+i*16,data);
        // Synthetic markers only for this browser transport regression.
        await backend.verify('GENESIS_SWAP_ACTIVE\nGENESIS_SWAP_NONRESIDENT pages=8\nGENESIS_SWAP_RECOVERED pages=8 faults=1\n');
        pool.close();return {stats:pool.stats,capacity:report.capacity};
      },interrupt);
      await pool.verify(swap.stats);
      assert.equal(swap.capacity.verifiedWithSpares,interrupt?4080:4096);
      if(interrupt){
        assert.equal(swap.capacity.replacedByWrite,16);
        assert.equal(swap.capacity.recoveredWrite.verifiedPages,16);
        assert.equal(swap.capacity.recoveredWrite.originalAcks,3);
      }
      assert.equal(unexpected,0);
      console.log('GENESIS_RTC_SWAP_PREFLIGHT_PASSED',JSON.stringify(swap.capacity));
      await pool.close();await client.close();
    }
    // Unexpected channel drop must reconnect and reassign retained shards.
    {
      const client=await browser.newPage();
      pool=await installPool(browser,client,origin);
      await client.goto(origin+'/genesis-rtc/peer.html');
      await client.evaluate(async()=>{
        const {connectPool}=await import('./transport.mjs');
        const {sha256}=await import('/genesis-storage/disk.mjs');
        const {WIDTH}=await import('/genesis-ram/pages.mjs');
        const ids=await window.rtcIds();
        const pool=await connectPool(ids,window.rtcSignal,window.rtcDrop);
        window.__rtcPool=pool;
        const peer=pool.peers[0];
        const bytes=crypto.getRandomValues(new Uint8Array(WIDTH));
        const hash=await sha256(bytes);
        await peer.put(hash,bytes);
        window.__shard={hash,bytes};
      });
      const reconnect=await client.evaluate(async()=>{
        const peer=window.__rtcPool.peers[0];
        const {hash,bytes}=window.__shard;
        // Drop the local wire while the provider page keeps retained shards.
        peer.dropChannel();
        const until=performance.now()+10000;
        while(peer.stats.reconnects<1&&performance.now()<until)await new Promise(r=>setTimeout(r,50));
        if(peer.stats.reconnects<1)throw Error('reconnect did not complete: '+JSON.stringify(peer.connectionState()));
        const got=await peer.get(hash);
        return {
          reconnects:peer.stats.reconnects,
          outstanding:peer.connectionState().outstanding,
          state:peer.connectionState().state,
          same:got.length===bytes.length&&got.every((b,i)=>b===bytes[i])
        };
      });
      assert.ok(reconnect.reconnects>=1,'expected automatic RTC reconnect');
      assert.equal(reconnect.same,true);
      assert.equal(reconnect.state,'open');
      assert.equal(unexpected,0);
      console.log('GENESIS_RTC_RECONNECT_PASSED',JSON.stringify(reconnect));
      await pool.close();await client.close();
    }
  }finally{await pool?.close();await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
