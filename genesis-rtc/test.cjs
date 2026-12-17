const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const files=new Map(['genesis-rtc/peer.html','genesis-rtc/transport.mjs','genesis-ram/pages.mjs',
 'genesis-ram/exercise.mjs','genesis-storage/disk.mjs'].map(f=>['/'+f,fs.readFileSync(path.join(__dirname,'..',f))]));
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
  }finally{await pool?.close();await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
