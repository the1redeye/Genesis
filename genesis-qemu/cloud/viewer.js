const el=id=>document.getElementById(id);
const token=location.hash.slice(1);
history.replaceState(null,'','/');
let current,client,version=0,changing=false;
const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
async function request(path,method='GET',body){
  const response=await fetch('/v1/'+path,{method,headers,body});
  const data=await response.json();
  if(!response.ok)throw Error(response.status===401?'Open the private link from the host.':data.error||'Request failed');
  return data;
}
async function refresh(){
  const ticket=++version;
  try{
    const fleet=await request('fleet');
    if(ticket!==version)return;
    const previous=current?.id;
    [current,client]=fleet.instances;
    el('pair').hidden=fleet.state==='SINGLE';
    el('address').textContent=current?.address||'—';
    el('client-address').textContent=client?.address||'—';
    el('client-state').textContent=client?.state||'READY';
    el('client-id').textContent=client?.id||'';
    el('client-beat').textContent=client?.heartbeat||'—';
    el('route').textContent=fleet.state;
    el('add').hidden=!fleet.canAdd;
    el('remove').hidden=!client||['STOPPED','STOPPING'].includes(client.state);
    el('fetch').hidden=fleet.state!=='CONNECTED';
    el('hint').textContent=({WAITING:fleet.canAdd?'The server is ready. Start a second Linux VM to connect automatically.':client?.state==='BUILD'?'Booting the client…':'Start the server first.',
      CONNECTING:'Connecting the guests…',CONNECTED:'The client can request a page from 10.78.0.1 on port 8082.',
      ERROR:'Connection failed. Stop both guests to reset.',OFFLINE:'Route offline. Stop both guests before starting a new pair.'})[fleet.state]||'';
    el('result').textContent=fleet.proof?'HTTP 200 · request '+fleet.proof.count+' · '+fleet.proof.peers[1].rx+' bytes received in total':'';
    el('details').hidden=!fleet.proof;
    el('page').textContent=fleet.proof?.html||'';
    if(previous!==current?.id||current?.state!=='ACTIVE')el('response').hidden=true;
    el('check').hidden=current?.state!=='ACTIVE';
    el('network').hidden=current?.state!=='ACTIVE';
    if(previous!==current?.id||current?.state!=='ACTIVE')el('net-result').hidden=true;
    const state=current?.state||'READY';
    el('state').textContent=state;
    el('id').textContent=current?.id||'';
    el('beat').textContent=current?.heartbeat||'—';
    el('kernel').textContent=current?.kernel||'—';
    el('replicas').textContent=current?.replicas??'—';
    el('work').textContent=current?.verifiedMiB?current.verifiedMiB+' MiB':'—';
    el('note').textContent=({BUILD:'Booting Linux and testing provider loss. This can take several minutes.',STALE:'No fresh heartbeat. Check the host.',ERROR:'Guest verification failed. Discard the instance to retry.'})[state]||'';
    el('create').hidden=!['READY','STOPPED'].includes(state);
    el('create').disabled=fleet.canStart===false||changing;
    el('stop').hidden=!['ACTIVE','BUILD','STALE','ERROR'].includes(state);
  }catch(e){
    if(ticket!==version)return;
    el('pair').hidden=true;
    el('network').hidden=true;el('net-result').hidden=true;
    el('check').hidden=true;el('response').hidden=true;el('state').textContent='OFFLINE';el('note').textContent=e.message;
    el('create').disabled=true;el('stop').hidden=true;
  }
}
async function change(path,method='POST',body){
  if(changing)return;
  changing=true;
  const buttons=['create','stop','add','remove','fetch'].map(el);
  buttons.forEach(b=>b.disabled=true);
  el('problem').textContent='';
  try{await request(path,method,body);}
  catch(e){el('problem').textContent=e.message;}
  finally{
    changing=false;
    buttons.forEach(b=>b.disabled=false);
    await refresh();
  }
}
el('create').onclick=()=>change('instances','POST',JSON.stringify({image:'genesis-linux-x86_64',vcpus:1,memoryMiB:256}));
function discard(vm){
  if(confirm('Stop this VM and discard its disk and memory?'))change('instances/'+vm.id,'DELETE');
}
el('stop').onclick=()=>discard(current);
el('remove').onclick=()=>discard(client);
el('add').onclick=()=>change('fleet/client');
el('fetch').onclick=()=>change('fleet/fetch');
refresh();setInterval(()=>refresh(),1500);

el('check').onclick=async()=>{
  const id=current.id;
  el('check').disabled=true;el('network').disabled=true;
  try{
    const r=await fetch('/v1/instances/'+id+'/health',{headers:{Authorization:'Bearer '+token}});
    if(!r.ok)throw Error('Guest did not respond');
    const body=await r.json();
    if(current?.id===id&&current.state==='ACTIVE'){
      el('response').textContent='HTTP 200 · Linux PID '+body.pid+' · port '+body.port+' · request '+body.requests;
      el('response').hidden=false;
    }
  }catch{
    if(current?.id===id&&current.state==='ACTIVE'){
      el('response').textContent='Guest HTTP check failed. Try again.';
      el('response').hidden=false;
    }
  }finally{el('check').disabled=false;el('network').disabled=false;}
};
el('network').onclick=async()=>{
  const id=current.id;
  const result=el('net-result');
  el('check').disabled=true;el('network').disabled=true;
  result.hidden=false;
  result.textContent='Checking the private route…';
  try{
    const r=await fetch('/v1/instances/'+id+'/network-check',{method:'POST',headers:{Authorization:'Bearer '+token}});
    if(!r.ok)throw Error('Route unavailable');
    const proof=await r.json();
    if(current?.id===id&&current.state==='ACTIVE')
      result.textContent=proof.address+' · '+proof.frames+' UDP replies · '+proof.elapsedMs+' ms · '+proof.bytesPerSecondEachWay+' B/s limit per direction';
  }catch{result.textContent='Private route check failed. Try again.';}
  finally{el('check').disabled=false;el('network').disabled=false;}
};
