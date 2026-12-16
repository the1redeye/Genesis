const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const linux=process.argv.includes('--linux');
const root=path.resolve(process.env.RUNNER_TEMP,'upstream-boot-test');
const mime={'.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.iso':'application/octet-stream','.css':'text/css'};
const server=http.createServer((req,res)=>{
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  try{
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/'){
      res.setHeader('Content-Type','text/html');
      res.end('<!doctype html><meta charset="utf-8"><title>QEMU upstream boot</title><link rel="stylesheet" href="/vendor/xterm.css"><div id="terminal"></div><pre>Loading</pre><script type="module" src="/browser.mjs"></script>');
      return;
    }
    const name=path.resolve(root,'.'+decodeURIComponent(url.pathname));
    if(!name.startsWith(root+path.sep)||!fs.statSync(name).isFile())throw Error('Not found');
    res.setHeader('Content-Type',mime[path.extname(name)]||'application/octet-stream');
    res.setHeader('Content-Length',fs.statSync(name).size);
    fs.createReadStream(name).pipe(res);
  }catch{res.writeHead(404);res.end('Not found');}
});
(async()=>{
  let browser,page;
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    browser=await chromium.launch({headless:true});
    page=await browser.newPage();
    page.on('console',m=>console.log(m.type()+': '+m.text()));
    page.on('pageerror',e=>console.error('PAGE ERROR:',e.message));
    page.on('requestfailed',r=>console.error('REQUEST FAILED:',r.url(),r.failure()?.errorText));
    await page.goto('http://127.0.0.1:'+server.address().port+'/'+(linux?'?probe=linux':''),{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>['passed','failed'].includes(window.upstreamBoot?.stage),null,{timeout:linux?390000:210000});
    const r=await page.evaluate(()=>window.upstreamBoot);
    console.log(JSON.stringify(r));
    assert.equal(r.stage,'passed');assert.equal(r.booted,true);assert.equal(r.ptyReady,true);assert.equal(r.moduleReady,true);assert.equal(r.guestVcpus,1);assert.equal(r.tcgThreadMode,'multi');if(linux){assert.match(r.guestProof,/UPSTREAM_LINUX_USERSPACE_OK arch=x86_64 pid=1 kernel=[^\s]+\r?\n/);console.log('UPSTREAM_LINUX_USERSPACE_OK');}
    else{assert.ok(r.guestProof.includes('UPSTREAM_QEMU_X86_BOOT_OK\n'));console.log('UPSTREAM_QEMU_X86_BOOT_OK');}
  }catch(e){
    console.error(e);
    if(page)try{console.error(JSON.stringify(await page.evaluate(()=>window.upstreamBoot)));}catch{}
    process.exitCode=1;
  }finally{await browser?.close();server.close();}
})();
