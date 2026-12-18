// Single-project loopback adapter. The same manager owns dashboard and CLI requests.
const image={id:'f5119bb5-c879-4b16-a3b5-fd8c6234d608',name:'genesis-linux-x86_64',status:'active',disk_format:'iso',visibility:'private',min_ram:256,min_disk:0};
const flavor={id:'1',name:'genesis.tiny',ram:256,vcpus:1,disk:0,swap:0,ephemeral:0,'os-flavor-access:is_public':true};
function compute(manager,profile,origin,token,trace=false,projectId){
  const base=origin+'/v2.1';
  const links=path=>[{rel:'self',href:base+path}];
  const version={id:'v2.1',status:'CURRENT',min_version:'2.1',version:'2.1',links:links('/')};
  function server(vm){
    const status=({STALE:'UNKNOWN',STOPPING:'DELETING'})[vm.state]||vm.state;
    return {id:vm.id,tenant_id:projectId,name:vm.name||'genesis',status,links:links('/servers/'+vm.id),
      image:{id:image.id,links:links('/images/'+image.id)},flavor:{id:flavor.id,links:links('/flavors/'+flavor.id)},
      addresses:{},security_groups:[],metadata:{},created:vm.created,updated:vm.created,
      progress:status==='ACTIVE'?100:0,'os-extended-volumes:volumes_attached':[]};
  }
  return async(req,res)=>{
    const u=new URL(req.url,origin),path=u.pathname.replace(/^\/v2(?:\.1)?(?=\/|$)/,'').replace(/\/$/,'');
    const send=(code,data)=>{
      res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(data===undefined?undefined:JSON.stringify(data));
    };
    const fail=(code,message)=>send(code,{[({400:'badRequest',401:'unauthorized',404:'itemNotFound',409:'conflictingRequest'})[code]||'error']:{code,message}});
    const get=req.method==='GET';
    if(trace)console.log(req.method,u.pathname,Array.from(u.searchParams.keys()));
    if(get&&path==='')return send(200,u.pathname==='/'?{versions:[version]}:{version});
    if(req.headers['x-auth-token']!==token)return fail(401,'Invalid lab token');
    if(get){
      for(const [key,value] of [['image',image],['flavor',flavor]]){
        const root='/'+key+'s';
        if(path===root||path===root+'/detail'){
          const name=u.searchParams.get('name');
          return send(200,{[key+'s']:!name||name===value.name?[value]:[]});
        }
        if(path===root+'/'+value.id||path===root+'/'+value.name){
          return send(200,key==='image'?{...value,image:value}:{flavor});
        }
      }
    }
    if(req.method==='POST'&&path==='/servers'){
      let body='';
      for await(const chunk of req){body+=chunk;if(body.length>8192)return fail(413,'Request too large');}
      let obj;try{obj=JSON.parse(body);}catch{return fail(400,'Invalid JSON');}
      const s=obj?.server;
      if(trace)console.log('create fields',Object.keys(obj||{}),Object.keys(s||{}));
      if(!s||Object.keys(obj).length!==1||typeof s.name!=='string'||!/^[-a-zA-Z0-9_. ]{1,64}$/.test(s.name)||
        s.imageRef!==image.id||String(s.flavorRef)!==flavor.id)return fail(400,'Unsupported profile');
      for(const [k,v] of Object.entries(s)){
        if(['imageRef','flavorRef','name'].includes(k))continue;
        if(['min_count','max_count'].includes(k)&&v===1)continue;
        if(['metadata','security_groups','networks','block_device_mapping_v2','personality'].includes(k)&&(v===null||(typeof v==='object'&&!Object.keys(v).length)))continue;
        if(k==='block_device_mapping_v2'&&Array.isArray(v)&&v.length===1){
          const disk=v[0];
          if(disk&&Object.keys(disk).length===5&&disk.uuid===image.id&&disk.boot_index===0&&
            disk.source_type==='image'&&disk.destination_type==='local'&&disk.delete_on_termination===true)continue;
        }
        if(k==='networks'&&v==='none')continue;
        if(k==='config_drive'&&v===false)continue;
        return fail(400,'Unsupported field '+k);
      }
      try{
        const vm=manager.create(profile,s.name);
        res.setHeader('Location',base+'/servers/'+vm.id);
        return send(202,{server:{id:vm.id,links:links('/servers/'+vm.id)}});
      }catch(e){return fail(e.status||500,'Cannot create server');}
    }
    const vm=manager.get(),current=vm&&vm.state!=='STOPPED'?server(vm):null;
    if(get&&(path==='/servers'||path==='/servers/detail')){
      const name=u.searchParams.get('name'),status=u.searchParams.get('status');
      const found=current&&(!name||name===current.name||name==='^'+current.name+'$')&&(!status||status===current.status);
      return send(200,{servers:found?[current]:[]});
    }
    if(current&&path==='/servers/'+current.id){
      if(get)return send(200,{server:current});
      if(req.method==='DELETE'){await manager.stop(current.id);return send(204);}
    }
    return fail(404,'Unknown resource');
  };
}
module.exports={compute,image,flavor};
