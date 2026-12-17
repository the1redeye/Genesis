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
async function provider(){
  const input=createInterface({input:process.stdin});
  const [url]=await once(input,'line');
  const {browser,page}=await launch();
  try{
    await page.goto(url,{waitUntil:'commit'});
    await page.waitForFunction(()=>document.body?.dataset.stage==='failed'||document.querySelector('#role')?.textContent.startsWith('Memory provider '),null,{timeout:30000}).catch(()=>{});
    console.error('Provider',process.argv[3],await page.innerText('#status'));
    for await(const command of input){
      if(command==='stop')break;
      assert.equal(command,'stats');
      const stats=await page.evaluate(async()=> {
        const {snapshot}=await import('/genesis-lan/app.mjs');
        return snapshot();
      });
      console.log(JSON.stringify(stats));
    }
  }finally{await browser.close();input.close();}
}
function start(i,link){
  const child=spawn('sudo',['-n','ip','netns','exec','genpeer'+i,'runuser','-u',os.userInfo().username,
    '--','env','HOME='+os.homedir(),'NODE_PATH='+process.env.NODE_PATH,process.execPath,__filename,'provider',String(i)],
    {stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:child.stdout});
  child.stdin.on('error',()=>{});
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
    for(let i=1;i<=7;i++)clients.push(start(i,labRun.links[i]));
    await page.goto(labRun.links[0],{waitUntil:'commit'});
    async function stage(expected){
      await page.waitForFunction(s=>[s,'failed'].includes(document.body?.dataset.stage),expected,{timeout:expected==='writing'?50000:150000});
      assert.equal(await page.getAttribute('body','data-stage'),expected,await page.innerText('#status'));
      console.log('Owner reached',expected);
    }
    await stage('writing');
    server.close();server.closeAllConnections();
    await stage('first-loss');
    cut(3,4);
    await stage('disconnect');
    cut(1,2);
    await stage('passed');
    const result=JSON.parse(await page.innerText('#result'));
    assert.equal(result.localProviders,0);
    assert.equal(result.verifiedAfterDisconnect,4096);
    const stats=await Promise.all(clients.map(c=>c.stats()));
    const traffic=stats.map((s,i)=>{
      assert.equal(s.slotWrites,4096);
      assert.equal(s.slotReads,[8192,8192,0,0,16384,8192,8192][i]);
      const bytes=name=>Number(fs.readFileSync('/sys/class/net/gport'+(i+1)+'/statistics/'+name+'_bytes','utf8'));
      const rx=bytes('rx'),tx=bytes('tx');
      assert.ok(rx>=(s.slotReads+s.slotWrites)*1366&&tx>=s.slotWrites*1366);
      return {provider:i+1,reads:s.slotReads,writes:s.slotWrites,rx,tx};
    });
    console.log('GENESIS_NETWORK_LOSS_PASSED',JSON.stringify({result,traffic,physicalHosts:1}));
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
