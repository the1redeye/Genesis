const assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process');
const {once}=require('node:events');
const {createInterface}=require('node:readline');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require('playwright');
async function launch(){
  const browser=await chromium.launch({args:['--disable-features=WebRtcHideLocalIpsWithMdns']});
  const page=await browser.newPage({ignoreHTTPSErrors:true});
  page.on('requestfailed',req=>console.error('Browser request failure',req.failure()?.errorText));
  return {browser,page};
}
const automatic=process.argv[2]==='automatic';
async function provider(){
  const input=createInterface({input:process.stdin});
  const [url]=await once(input,'line');
  const {browser,page}=await launch();
  try{
    const hold=Number(process.argv[4]);
    if(hold){
      // Intercept one real read reply on the provider side. Release only
      // after the parent has verified the virtual link is physically down.
      await page.exposeFunction('pendingRead',async()=>{
        const done=once(input,'line',{signal:AbortSignal.timeout(4000)});
        console.log('pending');
        assert.equal((await done)[0],'release');
      });
      await page.addInitScript(n=>{
        const send=RTCDataChannel.prototype.send;
        RTCDataChannel.prototype.send=function(bytes){
          if(bytes[4]===3&&--n===0){
            window.pendingRead().then(()=>{try{send.call(this,bytes);}catch{}});
            return;
          }
          return send.call(this,bytes);
        };
      },hold);
    }
    await page.goto(url,{waitUntil:'commit'});
    await page.waitForFunction(()=>document.body?.dataset.stage==='failed'||document.querySelector('#role')?.textContent.startsWith('Memory provider '),null,{timeout:30000}).catch(()=>{});
    console.error('Provider',process.argv[3],await page.innerText('#status'));
    for await(const command of input){
      if(command==='stop')break;
      if(command==='release')continue;
      assert.equal(command,'stats');
      const stats=await page.evaluate(async()=> {
        const {snapshot}=await import('/genesis-lan/app.mjs');
        return snapshot();
      });
      console.log(JSON.stringify(stats));
    }
  }finally{await browser.close();input.close();}
}
function start(i,link,hold,onPending){
  const child=spawn('sudo',['-n','ip','netns','exec','genpeer'+i,'runuser','-u',os.userInfo().username,
    '--','env','HOME='+os.homedir(),'NODE_PATH='+process.env.NODE_PATH,process.execPath,__filename,'provider',String(i),String(hold)],
    {stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:child.stdout});
  child.stdin.on('error',()=>{});
  lines.on('line',line=>{
    if(line==='pending')onPending(i);
  });
  child.stdin.write(link+'\n');
  return {child,async stats(){
    const response=once(lines,'line',{signal:AbortSignal.timeout(15000)});
    child.stdin.write('stats\n');
    return JSON.parse((await response)[0]);
  }};
}
function cut(a,b){
  for(const i of [a,b]){
    execFileSync('sudo',['-n','ip','link','set','gport'+i,'down']);
    assert.equal(fs.readFileSync('/sys/class/net/gport'+i+'/operstate','utf8').trim(),'down');
  }
}
async function run(){
  const {lab}=await import('./server.mjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'genesis-net-'));
  const clients=[];
  let server,browser,page;
  try{
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
      '-keyout','key.pem','-out','cert.pem'],{cwd:dir,stdio:'ignore'});
    const key=fs.readFileSync(path.join(dir,'key.pem')),cert=fs.readFileSync(path.join(dir,'cert.pem'));
    const labRun=lab({key,cert,origin:'https://10.203.91.1:18443',count:7});
    server=labRun.server;
    const seen=new Set();
    server.on('request',(req,res)=>{
      const k=[req.socket.remoteAddress,req.url.split('?')[0],res.statusCode].join(' ');
      if(req.url==='/signal'&&!seen.has(k)){seen.add(k);console.log('Lab request',k);}
    });
    await new Promise((ok,fail)=>{server.on('error',fail);server.listen(18443,'10.203.91.1',ok);});
    ({browser,page}=await launch());
    const active=[1,2,3,4,5];
    const pick=()=>active.splice(require('node:crypto').randomInt(active.length),1)[0];
    const first=[pick(),pick()].sort((a,b)=>a-b),second=active.slice(0,2);
    const pending=[];
    function onPending(i){
      pending.push(i);
      if(pending.length%2===0){
        const pair=pending.slice(-2).sort((a,b)=>a-b);
        assert.deepEqual(pair,pending.length===2?first:second);
        cut(...pair);
        for(const index of pair)clients[index-1].child.stdin.write('release\n');
        console.log('Link cuts with replies pending',pair);
      }
    }
    for(let i=1;i<=7;i++){
      const hold=first.includes(i)?1:second.includes(i)?258:0;
      clients.push(start(i,labRun.links[i],automatic?hold:0,onPending));
    }
    await page.goto(automatic?labRun.links[0].replace('/#','/#recovery-'):labRun.links[0],{waitUntil:'commit'});
    async function stage(expected){
      await page.waitForFunction(s=>[s,'failed'].includes(document.body?.dataset.stage),expected,{timeout:expected==='writing'?50000:150000});
      assert.equal(await page.getAttribute('body','data-stage'),expected,await page.innerText('#status'));
      console.log('Owner reached',expected);
    }
    await stage('writing');
    server.close();server.closeAllConnections();
    if(!automatic){
      await stage('first-loss');
      cut(3,4);
      await stage('disconnect');
      cut(1,2);
    }
    await stage('passed');
    const result=JSON.parse(await page.innerText('#result'));
    assert.equal(result.localProviders,0);
    assert.equal(result.verifiedAfterDisconnect,4096);
    if(automatic){
      assert.equal(pending.length,4);
      assert.deepEqual(result.events.map(e=>e.lost),[first,second]);
      assert.deepEqual(result.events.map(e=>e.verified),[4096,0]);
      assert.equal(result.refused,true);
    }
    const stats=await Promise.all(clients.map(c=>c.stats()));
    const traffic=stats.map((s,i)=>{
      assert.equal(s.slotWrites,4096);
      const reads=first.includes(i+1)?16:second.includes(i+1)?4128:i===5?8208:i===6?8192:12320;
      assert.equal(s.slotReads,automatic?reads:[8192,8192,0,0,16384,8192,8192][i]);
      const bytes=name=>Number(fs.readFileSync('/sys/class/net/gport'+(i+1)+'/statistics/'+name+'_bytes','utf8'));
      const rx=bytes('rx'),tx=bytes('tx');
      assert.ok(rx>=(s.slotReads+s.slotWrites-(pending.includes(i+1)?16:0))*1366&&tx>=s.slotWrites*1366);
      return {provider:i+1,reads:s.slotReads,writes:s.slotWrites,rx,tx};
    });
    console.log(automatic?'GENESIS_INFLIGHT_RECOVERY_PASSED':'GENESIS_NETWORK_LOSS_PASSED',JSON.stringify({result,traffic,physicalHosts:1}));
  }catch(error){
    if(page)console.error(await page.innerText('body',{timeout:3000}).catch(()=>'No owner state'));
    throw error;
  }finally{
    for(const {child} of clients)child.stdin.end('stop\n');
    await browser?.close();if(server?.listening)server.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
(process.argv[2]==='provider'?provider():run()).catch(e=>{console.error(e.message);process.exitCode=1;});
