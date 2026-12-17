const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {chromium,request}=require('playwright');
(async()=>{
  const {lab}=await import('./server.mjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'genesis-lan-'));
  const browsers=[];
  try{
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
      '-keyout','key.pem','-out','cert.pem'],{cwd:dir,stdio:'ignore'});
    const key=fs.readFileSync(path.join(dir,'key.pem')),cert=fs.readFileSync(path.join(dir,'cert.pem'));
    for(let i=0;i<3;i++)browsers.push(await chromium.launch({headless:true}));
    for(const count of [1,2]){
      const port=18443+count,origin='https://127.0.0.1:'+port;
      const {server,links}=lab({key,cert,origin,count});
      const api=await request.newContext({ignoreHTTPSErrors:true});
      const pages=[];
      try{
        await new Promise((resolve,reject)=>{server.on('error',reject);server.listen(port,'127.0.0.1',resolve);});
        const auth='Bearer '+links[0].slice(-32);
        const post=async(originHeader,token,data)=> (await api.post(origin+'/signal',
          {headers:{origin:originHeader,authorization:token},data})).status();
        assert.equal(await post(origin,'Bearer invalid',{}),401);
        assert.equal(await post('https://other.invalid',auth,{}),403);
        assert.equal(await post(origin,auth,{index:count}),400);
        assert.equal((await api.get(origin+'/genesis-lan/server.mjs')).status(),403);
        for(const [i,url] of links.entries()){
          const page=await browsers[i].newPage({ignoreHTTPSErrors:true});pages.push(page);
          page.on('pageerror',err=>console.error(err.message));
          page.on('console',m=>{if(m.type()==='error')console.log(m.text().split('#')[0]);});
          await page.goto(url,{waitUntil:'commit'});
        }
        const [owner,...peers]=pages;
        const stage=async expected=>{
          await owner.waitForFunction(s=>[s,'failed'].includes(document.body?.dataset.stage),expected,{timeout:180000});
          assert.equal(await owner.getAttribute('body','data-stage'),expected,await owner.innerText('#status'));
        };
        await stage('disconnect');
        for(const page of pages)assert.equal(page.url(),origin+'/');
        assert.equal(await post(origin,auth,{index:0,description:{type:'offer',sdp:'v=0'}}),409);
        await Promise.all(peers.map(page=>page.click('#leave')));
        await stage('passed');
        const result=JSON.parse(await owner.innerText('#result'));
        assert.equal(result.verifiedAfterDisconnect,4096);
        assert.equal(result.linkedProviders,count);
        console.log('GENESIS_LAN_PASSED',JSON.stringify({...result,browserProcesses:pages.length}));
      }catch(error){
        for(const page of pages)console.error(await page.innerText('body',{timeout:3000}).catch(()=>'<unavailable>'));
        throw error;
      }finally{
        await Promise.all(pages.map(p=>p.close()));await api.dispose();server.closeAllConnections();server.close();
      }
    }
  }finally{
    await Promise.all(browsers.map(b=>b.close()));fs.rmSync(dir,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
