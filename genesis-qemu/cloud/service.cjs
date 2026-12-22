const http=require('node:http');
// The native /v1 management API is the runtime control plane. The optional
// Compute adapter is loaded only when a client actually calls /v2.1.
let computeModule;
function loadCompute(){
  if(computeModule!==undefined)return computeModule;
  try{computeModule=require('../../genesis-openstack/compute.cjs').compute;}
  catch(error){
    const missing=error.code==='MODULE_NOT_FOUND'&&String(error.message).includes('genesis-openstack/compute.cjs');
    if(!missing)throw error;
    computeModule=null;
  }
  return computeModule;
}
const {randomUUID,randomBytes}=require('node:crypto');
const {fork,execFileSync}=require('node:child_process');
const {readFileSync,readdirSync}=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const profile={image:'genesis-linux-x86_64',vcpus:1,memoryMiB:256};
function hostCores(){
  return typeof os.availableParallelism==='function'?os.availableParallelism():os.cpus().length;
}
function canPinPair(){
  return process.platform==='linux'&&hostCores()>=4;
}
function descendantPids(pid){
  const seen=new Set([pid]),stack=[pid];
  while(stack.length){
    const current=stack.pop();
    let tasks=[];
    try{tasks=readdirSync('/proc/'+current+'/task');}catch{continue;}
    for(const tid of tasks){
      let kids='';
      try{kids=readFileSync('/proc/'+current+'/task/'+tid+'/children','utf8');}catch{continue;}
      for(const kid of kids.trim().split(/\s+/).filter(Boolean).map(Number)){
        if(!seen.has(kid)){seen.add(kid);stack.push(kid);}
      }
    }
  }
  return [...seen];
}
function pinTree(pid,cpuList){
  if(!pid||!canPinPair())return;
  for(const current of descendantPids(pid)){
    try{execFileSync('/usr/bin/taskset',['-apc',cpuList,String(current)],{stdio:'ignore'});}
    catch{}
  }
  console.error('GENESIS_PAIR_REPIN',pid,cpuList);
}
function launch(pair,hardware,slot=0){
  const file=path.join(__dirname,'../smoke/browser-test.cjs');
  const args=['--linux-iso','--socket-peers','--writable-disk','--loss-on-write','--managed',...(pair?['--pair']:[])];
  const options={env:{...process.env,GENESIS_HARDWARE:JSON.stringify(hardware)},stdio:['ignore','inherit','inherit','ipc']};
  // Two concurrent QEMU-wasm guests on the same shared CPUs can freeze one
  // guest while its browser page keeps answering. The first guest boots alone,
  // so leave it unpinned and keep the runtime's four-worker pthread pool.
  // Pin the client at spawn, then pin the live server just before the client starts.
  if(pair&&canPinPair()&&slot){
    options.execPath='/usr/bin/taskset';
    options.execArgv=['-c','2,3',process.execPath];
    console.error('GENESIS_PAIR_PIN',slot,'2,3');
  }
  return fork(file,args,options);
}
const {createPool}=require('../../genesis-pool/pool.cjs');
// The built-in contributor shares the owner's lifetime. This fixed lab
// budget covers guest profiles only, excluding browser and QEMU overhead.
// External pools keep their own clocks and heartbeat policies.
function localCapacity(){
  const pool=createPool({now:()=>0});
  pool.join('local',{vcpus:2,memoryMiB:512});
  return pool.cloud;
}
function controller(start=launch,paired=false,capacity=localCapacity(),slot=0){
  let onActive=()=>{};
  const calls=new Map();
  function cancel(){
    for(const finish of calls.values())finish({error:'Owner stopped'});
  }
  async function rpc(id,action,arg){
    if(get(id).state!=='ACTIVE'||!worker?.connected)error(503,'Guest unavailable');
    const key=randomUUID();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>finish({error:'Guest timeout'}),25000);
      function finish(m){
        if(!calls.delete(key))return;
        clearTimeout(timer);
        if(m.error)reject(Object.assign(Error(m.error),{status:502}));
        else resolve(m.value);
      }
      calls.set(key,finish);
      try{worker.send({type:'pair',key,action,arg},err=>{if(err)finish({error:err.message});});}
      catch(e){finish({error:e.message});}
    });
  }
  let pending=null;
  let instance=null,worker=null,exited=Promise.resolve(),last=0;
  let reservation=null;
  const view=()=>instance&&{...instance,hardware:reservation?capacity.describe(reservation):null};
  function error(code,msg){throw Object.assign(Error(msg),{status:code});}
  function create(spec,name='genesis'){
    if(!spec||Object.keys(spec).length!==3||Object.entries(profile).some(([k,v])=>spec[k]!==v))
      error(422,'Only the tested Linux profile is available');
    if(worker)error(409,'The VM slot is occupied');
    const record={id:randomUUID(),name,created:new Date().toISOString(),...profile,state:'BUILD',heartbeat:0,bootId:null};
    try{
      reservation=capacity.reserve({vcpus:profile.vcpus,memoryMiB:profile.memoryMiB});
    }catch(e){
      if(e.message==='Insufficient capacity')error(503,'Genesis capacity unavailable');
      throw e;
    }
    let child,hardware;
    try{
      const allocation=capacity.describe(reservation);
      const {vcpus,memoryMiB}=allocation.resources;
      if(allocation.id!==reservation||allocation.capacity==='unavailable'||
         vcpus!==profile.vcpus||memoryMiB!==profile.memoryMiB)
        error(503,'Invalid Genesis allocation');
      hardware=Object.freeze({id:reservation,vcpus,memoryMiB});
      child=start(paired,hardware,slot);
    }
    catch(e){capacity.release(reservation);reservation=null;throw e;}
    worker=child;instance=record;
    exited=new Promise(resolve=>{
      child.once('close',()=>{
        pending?.finish(null);cancel();
        record.state=record.state==='STOPPING'?'STOPPED':'ERROR';
        // An error signal or stop request alone does not prove the owner exited.
        capacity.release(reservation);reservation=null;
        worker=null;resolve();
      });
    });
    child.on('error',()=>{if(record.state!=='STOPPING')record.state='ERROR';});
    child.on('message',m=>{
      if(worker!==child)return;
      if(m?.type==='pair'){calls.get(m.key)?.(m);return;}
      if(m?.type==='http'||m?.type==='network'){
        if(worker===child&&pending?.type===m.type&&pending.challenge===m.challenge)pending.finish(m.body);
        return;
      }
      if(!['BUILD','ACTIVE'].includes(record.state))return;
      if(start===launch && (m?.hardware?.id!==hardware.id||
         m.hardware.vcpus!==hardware.vcpus||m.hardware.memoryMiB!==hardware.memoryMiB)){
        record.state='ERROR';child.send('stop');return;
      }
      if(m?.stage!=='passed'||!m.bootId||(record.bootId&&record.bootId!==m.bootId)||
         !Number.isSafeInteger(m.heartbeat)||m.heartbeat<=record.heartbeat||
         m.replicas!==3||m.verifiedMiB!==272||!m.kernel){
        record.state='ERROR';child.send('stop');return;
      }
      last=Date.now();
      Object.assign(record,{state:'ACTIVE',heartbeat:m.heartbeat,bootId:m.bootId,
        kernel:m.kernel,replicas:m.replicas,verifiedMiB:m.verifiedMiB});
      onActive();
    });
    return view();
  }
  function get(id){
    if(id&&id!==instance?.id)error(404,'Unknown instance');
    const result=view();
    if(result?.state==='ACTIVE'&&(Date.now()-last>15000||result.hardware?.capacity==='unavailable'))result.state='STALE';
    return result;
  }
  async function health(id,type='http'){
    const vm=get(id);
    if(vm.state!=='ACTIVE'||!worker?.connected)error(503,'Guest unavailable');
    if(pending)error(429,'Guest gateway busy');
    const challenge=randomBytes(16).toString('hex');
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>finish(null),15000);
      function finish(body){
        if(pending?.challenge!==challenge)return;
        pending=null;clearTimeout(timer);
        if(type==='network'){
          if(body?.address==='10.77.0.1'&&body.peer==='10.77.0.2'&&body.frames===8&&body.bytesEachWay===4096&&
             body.bytesPerSecondEachWay===1024&&body.elapsedMs>=3499&&instance.state==='ACTIVE')resolve(body);
          else reject(Object.assign(Error('Guest network failed'),{status:502}));
          return;
        }
        if(body?.challenge!==challenge||body.kernel!==vm.kernel||body.service!=='genesis-linux'||
           body.port!==8080||!Number.isInteger(body.pid)||body.pid<=1||!Number.isSafeInteger(body.requests)||
           body.requests<2||instance.state!=='ACTIVE'){
          reject(Object.assign(Error('Guest request failed'),{status:502}));return;
        }
        resolve({service:body.service,challenge,kernel:body.kernel,pid:body.pid,requests:body.requests,port:body.port});
      }
      pending={challenge,finish,type};
      try{worker.send({type:type==='http'?'health':'network',challenge},err=>{if(err)finish(null);});}catch{finish(null);}
    });
  }
  async function stop(id){
    get(id);
    if(worker&&instance.state!=='STOPPING'){
      instance.state='STOPPING';pending?.finish(null);cancel();
      if(worker.connected)worker.send('stop');
    }
    const record=instance;
    if(!worker&&record?.state==='ERROR')record.state='STOPPED';
    await exited;
    return record&&{...record};
  }
  return {get,create,stop,health,rpc,whenActive(fn){onActive=fn;},
    pin(cpuList){if(start===launch)pinTree(worker?.pid,cpuList);}};
}
const {fleet}=require('./fleet.cjs');
function provision(capacity=localCapacity(),start=launch){
  return fleet(controller(start,true,capacity,0),controller(start,true,capacity,1));
}
// One local project per manager. Membership is issued by the host, never by the request.
const projects=new WeakMap();
function runtime(source=provision(),{maxInstances=2,identityFile}={}){
  if(!Number.isSafeInteger(maxInstances)||maxInstances<0)throw RangeError('Invalid quota');
  if(projects.has(source))throw Error('Manager already assigned to a project');
  const {projectId,ownerId,readerId}=require('./identity.cjs').identity(identityFile);
  projects.set(source,projectId);
  const inventory=()=>source.snapshot?.().instances??[source.get()];
  const used=()=>inventory().filter(vm=>vm&&vm.state!=='STOPPED').length;
  function admit(method,...args){
    // Both admission and the transition to BUILD are synchronous.
    // A full fleet is a slot conflict, not a new instance. Check that first so a
    // duplicate start still returns 409 after the project quota is already used.
    const snap=source.snapshot?.();
    const blocked=method==='add'?snap&&snap.canAdd===false:snap&&snap.canStart===false;
    if(!blocked&&used()>=maxInstances)throw Object.assign(Error('Project instance quota reached'),{status:403});
    return source[method](...args);
  }
  const manager={...source,create:(...args)=>admit('create',...args),
    add:(...args)=>admit('add',...args)};
  const sessions=new Set();
  let shutdown;
  async function attach(){
    if(shutdown)throw Error('Runtime stopped');
    const opening=openConsole({manager,projectId,ownerId,readerId,maxInstances,used},
      ()=>sessions.delete(opening));
    sessions.add(opening);
    try{return await opening;}catch(e){sessions.delete(opening);throw e;}
  }
  function close(){
    return shutdown??=(async()=>{
      await Promise.all([...sessions].map(p=>p.then(session=>session.detach(),()=>{})));
      await manager.stop();
    })();
  }
  return {attach,close};
}
async function listen(source,options){
  const host=runtime(source,options);
  const first=await host.attach();
  return {...first,attach:host.attach,close:host.close};
}
async function openConsole({manager,projectId,ownerId,readerId,maxInstances,used},removed){
  const secret=randomBytes(32).toString('hex');
  const reader=randomBytes(32).toString('hex');
  let closing;
  function detach(){
    return closing??=new Promise(resolve=>{
      server.close(()=>{removed();resolve();});
      server.closeAllConnections();
    });
  }
  const html=readFileSync(path.join(__dirname,'index.html'));
  const js=readFileSync(path.join(__dirname,'viewer.js'));
  let origin,handleCompute,readCompute;
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const send=(code,data,type='application/json')=>{
      res.writeHead(code,{'Content-Type':type});
      res.end(Buffer.isBuffer(data)?data:JSON.stringify(data));
    };
    try{
      if('http://'+req.headers.host!==origin||(req.headers.origin&&req.headers.origin!==origin))return send(403,{});
      if(req.method==='GET'&&req.url==='/')return send(200,html,'text/html; charset=utf-8');
      if(req.method==='GET'&&req.url==='/viewer.js')return send(200,js,'text/javascript');
      const nova=/^\/v2\.1(?:\/|$)/.test(req.url);
      const readOnly=nova?req.headers['x-auth-token']===reader:req.headers.authorization==='Bearer '+reader;
      if(readOnly&&req.method!=='GET')return send(403,{});
      if(nova){
        if(handleCompute===undefined){
          const compute=loadCompute();
          if(compute){
            handleCompute=compute({...manager,create(...args){
              if(closing)throw Object.assign(Error('Console detached'),{status:409});
              return manager.create(...args);
            }},profile,origin,secret,false,projectId);
            readCompute=compute(manager,profile,origin,reader,false,projectId);
          }else handleCompute=readCompute=null;
        }
        const handler=readOnly?readCompute:handleCompute;
        if(!handler)return send(404,{error:'Compute adapter is not installed'});
        return await handler(req,res);
      }
      if(!readOnly&&req.headers.authorization!=='Bearer '+secret)return send(401,{});
      if(req.url==='/v1/project'&&req.method==='GET')
        return send(200,{projectId,userId:readOnly?readerId:ownerId,role:readOnly?'reader':'owner',
          maxInstances,usedInstances:used()});
      if(readOnly&&req.url.endsWith('/health'))return send(403,{});
      if(req.url==='/v1/fleet'&&req.method==='GET')
        return send(200,manager.snapshot?.()||{instances:[manager.get()],state:'SINGLE'});
      if(manager.snapshot&&req.method==='POST'){
        if(req.url==='/v1/fleet/client')return send(202,manager.add(profile));
        if(req.url==='/v1/fleet/fetch')return send(200,await manager.fetchPage());
      }
      const net=req.url.match(/^\/v1\/instances\/([a-f0-9-]{36})\/network-check$/);
      if(net&&req.method==='POST')return send(200,await manager.health(net[1],'network'));
      const health=req.url.match(/^\/v1\/instances\/([a-f0-9-]{36})\/health$/);
      if(health&&req.method==='GET')return send(200,await manager.health(health[1]));
      const route=req.url.match(/^\/v1\/instances(?:\/([a-f0-9-]{36}))?$/);
      if(!route)return send(404,{});
      const id=route[1];
      if(req.method==='GET')return send(200,manager.get(id));
      if(req.method==='DELETE'&&id)return send(200,await manager.stop(id));
      if(req.method==='POST'&&!id){
        let raw='';
        for await(const chunk of req){raw+=chunk;if(raw.length>1024)return send(413,{});}
        let spec;try{spec=JSON.parse(raw);}catch{return send(400,{});}
        if(closing)return send(409,{});
        return send(202,manager.create(spec));
      }
      send(405,{});
    }catch(e){send(e.status||500,{error:e.status?e.message:'Service error'});}
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  origin='http://127.0.0.1:'+server.address().port;
  return {origin,readerHeaders:{Authorization:'Bearer '+reader},url:origin+'/#'+secret,headers:{Authorization:'Bearer '+secret},
    detach};
}
module.exports={runtime,provision,listen,controller,profile,fleet};
if(require.main===module)listen(undefined,{identityFile:process.env.GENESIS_IDENTITY_FILE}).then(service=>{
  console.log('Private Genesis management link',service.url);
  process.once('SIGINT',()=>service.close());process.once('SIGTERM',()=>service.close());
});
