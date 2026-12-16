/* Local acceptance harness only: manages real loopback peer processes.
   The browser makes its own direct HTTP requests to each provider. */
const {fork}=require('node:child_process'),crypto=require('node:crypto'),path=require('node:path');
async function createSocketHarness(origin){
  const token=crypto.randomBytes(32).toString('hex'),controlToken=crypto.randomBytes(32).toString('hex'),peers=[];
  async function stop(p){
    if(p.child.exitCode!==null||p.child.signalCode!==null)return;
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{p.child.kill('SIGKILL');reject(Error('Provider did not terminate'));},3000);
      p.child.once('exit',()=>{clearTimeout(timeout);resolve();});
      p.child.kill('SIGTERM');
    });
  }
  try{
    await Promise.all(Array.from({length:5},async(_,i)=>{
      const child=fork(path.join(__dirname,'../overlay/socket-provider.cjs'),[],{env:{...process.env,GENESIS_TEST_RPC_TOKEN:token,GENESIS_TEST_ALLOWED_ORIGIN:origin},stdio:['ignore','ignore','inherit','ipc']});
      const p={id:'provider-'+i,child,pid:child.pid,port:null};peers[i]=p;
      const m=await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Provider startup timeout')),4000);
        child.once('message',m=>{clearTimeout(timer);resolve(m);});
        child.once('error',e=>{clearTimeout(timer);reject(e);});
        child.once('exit',c=>{clearTimeout(timer);reject(Error('Early provider exit '+c));});
      });
      if(m.pid!==p.pid||!Number.isInteger(m.port))throw Error('Invalid peer endpoint');
      p.port=m.port;
    }));
  }catch(e){await Promise.allSettled(peers.filter(Boolean).map(stop));throw e;}
  return {
    config(){return {token,controlToken,providers:peers.map(({id,pid,port})=>({id,pid,url:'http://127.0.0.1:'+port+'/rpc'}))};},
    authorizeControl(value){return typeof value==='string'&&value===controlToken;},
    async failTwo(){
      await Promise.all([stop(peers[0]),stop(peers[1])]);
      return {terminated:[peers[0].pid,peers[1].pid],providerIds:[peers[0].id,peers[1].id]};
    },
    async close(){await Promise.allSettled(peers.map(stop));}
  };
}
module.exports={createSocketHarness};
