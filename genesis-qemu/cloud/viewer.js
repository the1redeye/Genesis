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
    current=await response.json();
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
    el('state').textContent='OFFLINE';el('note').textContent=e.message;
    el('create').disabled=true;el('stop').hidden=true;
  }finally{busy=false;}
}
el('create').onclick=()=>refresh('POST');
el('stop').onclick=()=>{if(confirm('Stop this VM and discard its disk and memory?'))refresh('DELETE');};
refresh();setInterval(()=>refresh(),1500);
