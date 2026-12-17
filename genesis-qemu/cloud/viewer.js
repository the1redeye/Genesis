const el=id=>document.getElementById(id);
const token=location.hash.slice(1);
history.replaceState(null,'','/');
let current,busy=false;
async function refresh(method='GET'){
  if(busy)return;
  busy=true;
  try{
    const response=await fetch('/v1/instances'+(method==='DELETE'?'/'+current.id:''),{
      method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:method==='POST'?JSON.stringify({image:'genesis-linux-x86_64',vcpus:1,memoryMiB:256}):undefined});
    if(!response.ok)throw Error(response.status===401?'Open the private link from the host.':'Request failed ('+response.status+')');
    const previous=current?.id;
    current=await response.json();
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
    el('create').disabled=false;
    el('stop').hidden=!['ACTIVE','BUILD','STALE','ERROR'].includes(state);
  }catch(e){
    el('network').hidden=true;el('net-result').hidden=true;
    el('check').hidden=true;el('response').hidden=true;el('state').textContent='OFFLINE';el('note').textContent=e.message;
    el('create').disabled=true;el('stop').hidden=true;
  }finally{busy=false;}
}
el('create').onclick=()=>refresh('POST');
el('stop').onclick=()=>{if(confirm('Stop this VM and discard its disk and memory?'))refresh('DELETE');};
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
