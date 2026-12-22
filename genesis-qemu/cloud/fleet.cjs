const {randomBytes}=require('node:crypto');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function fail(status,message){throw Object.assign(Error(message),{status});}
function fleet(server,client){
  const slots=[server,client];
  const records=()=>slots.map(slot=>slot.get());
  const live=vm=>vm&&vm.state!=='STOPPED';
  const active=()=>records().every(vm=>vm?.state==='ACTIVE');
  let link;
  function owner(id){
    if(!id)return server;
    return slots.find(s=>s.get()?.id===id)||fail(404,'Unknown instance');
  }
  function create(spec,name){
    if(records().some(live))fail(409,'Stop existing guests first');
    const vm=server.create(spec,name);
    link=null;
    return vm;
  }
  function add(spec){
    if(server.get()?.state!=='ACTIVE'||live(client.get())||link)
      fail(409,'Start a fresh active server first');
    server.pin?.('0,1');
    return client.create(spec,'genesis-client');
  }
  function snapshot(){
    const instances=records().map((vm,i)=>vm&&({...vm,address:'10.78.0.'+(i+1)}));
    const state=link?(active()?link.state:'OFFLINE'):'WAITING';
    return {instances,state,proof:state==='CONNECTED'?link.proof:null,
      canAdd:instances[0]?.state==='ACTIVE'&&!live(instances[1])&&!link,
      canStart:!instances.some(live)};
  }
  function check(session){
    if(link!==session||!active())fail(503,'Pair unavailable');
  }
  async function inspect(session,ready){
    const deadline=Date.now()+30000;
    do{
      check(session);
      const peers=await Promise.all(slots.map((slot,i)=>slot.rpc(session.ids[i],'inspect')));
      check(session);
      if(peers.some((p,i)=>p.error||p.address!=='10.78.0.'+(i+1)))fail(502,'Invalid route');
      if(peers.every(p=>p.state==='open')&&ready(peers))return peers;
      await wait(250);
    }while(Date.now()<deadline);
    fail(504,'Private route timed out');
  }
  async function connect(){
    if(link||!active())return;
    const session=link={ids:records().map(vm=>vm.id),state:'CONNECTING'};
    const [a,b]=session.ids;
    try{
      const offer=await server.rpc(a,'setup');
      check(session);
      const answer=await client.rpc(b,'setup',offer);
      check(session);
      await server.rpc(a,'accept',answer);
      await inspect(session,()=>true);
      session.state='CONNECTED';
    }catch(e){session.state='ERROR';console.error('Private route setup failed',e.message);}
  }
  slots.forEach(slot=>slot.whenActive(connect));
  async function fetchPage(){
    const session=link;
    if(session?.state!=='CONNECTED'||!active())fail(409,'Private route unavailable');
    if(session.busy)fail(429,'Request pending');
    session.busy=true;
    try{
      const nonce=randomBytes(16).toString('hex');
      const count=(session.proof?.count||0)+1;
      await client.rpc(session.ids[1],'get',nonce);
      const peers=await inspect(session,p=>p.every((s,i)=>s.requests===count&&
        s.tx>(session.proof?.peers[i].tx||0)&&s.tx===p[1-i].rx));
      const html=peers[1].html;
      const tag=session.proof?.tag||html.match(/<p>([a-f0-9]{16})<\/p>$/)?.[1];
      if(!tag||peers[0].html!==html||
         html!=='<!doctype html><title>Genesis</title><h1>Linux at 10.78.0.1</h1><p>'+nonce+'</p><p>'+count+'</p><p>'+tag+'</p>')
        fail(502,'Invalid guest reply');
      return session.proof={count,tag,html,peers:peers.map(({address,tx,rx})=>({address,tx,rx}))};
    }catch(e){session.state='ERROR';throw e;}
    finally{session.busy=false;}
  }
  return {create,add,snapshot,fetchPage,get:id=>owner(id).get(id),
    health:(id,type)=>owner(id).health(id,type),
    stop:id=>id?owner(id).stop(id):Promise.all(slots.map(s=>s.stop()))};
}
module.exports={fleet};
