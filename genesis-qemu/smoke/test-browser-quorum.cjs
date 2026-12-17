// Exercise the same Chromium WebCrypto, CORS and voter paths before compilation.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const files=new Map(['genesis-control/ballot.mjs','genesis-control/quorum.mjs',
  'genesis-control/disk-authority.mjs','genesis-storage/disk.mjs'].map(f=>['/'+f,fs.readFileSync(path.resolve(__dirname,'../..',f))]));
const server=http.createServer((req,res)=>{
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
  if(req.url==='/'){res.setHeader('Content-Type','text/html');return res.end('<!doctype html><title>Genesis</title>');}
  if(!files.has(req.url)){res.writeHead(404);return res.end();}
  res.setHeader('Content-Type','text/javascript');res.end(files.get(req.url));
});
(async()=>{
  let browser,voters;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const {createVoters}=await import('../../genesis-control/voter-harness.mjs');
    voters=await createVoters(origin);
    browser=await chromium.launch({headless:true});
    const page=await browser.newPage();await page.goto(origin);
    console.log('Chromium',browser.version());
    await page.evaluate(async config=>{
      const {openAuthority}=await import('/genesis-control/disk-authority.mjs');
      const key=Uint8Array.from(atob(config.roster[0].publicKey),c=>c.charCodeAt(0));
      await crypto.subtle.importKey('spki',key,'Ed25519',false,['verify']);
      const initial={id:'browser-preflight',generation:0,manifest:'a'.repeat(64)};
      window.authority=await openAuthority(initial,config);
      await window.authority.check(initial);
    },voters.config());
    await voters.failTwo();
    const result=await page.evaluate(async()=>{
      const next={id:'browser-preflight',generation:1,manifest:'b'.repeat(64)};
      await window.authority.commit(next);
      await window.authority.check(next);
      return window.authority.publications.map(p=>p.voters.length);
    });
    assert.deepEqual(result,[5,3]);
    console.log('GENESIS_BROWSER_QUORUM_PASSED',result);
  }finally{await browser?.close();await voters?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
