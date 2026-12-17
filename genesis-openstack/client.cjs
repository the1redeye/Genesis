const {promisify}=require('node:util');
const exec=promisify(require('node:child_process').execFile);
const {image,flavor}=require('./compute.cjs');
function client(origin,token){
  const env={PATH:process.env.PATH,HOME:process.env.HOME,LANG:'C.UTF-8',
    OS_AUTH_TYPE:'token_endpoint',OS_TOKEN:token,OS_URL:origin+'/v2.1',OS_COMPUTE_API_VERSION:'2.1'};
  async function call(...args){
    try{
      const {stdout}=await exec('openstack',args,{env,timeout:45000});
      return stdout.trim()?JSON.parse(stdout):null;
    }catch(e){throw Error(String(e.stderr||e.message).replaceAll(token,'[private]'));}
  }
  return {
    create:()=>call('server','create','--flavor',flavor.id,'--image',image.id,'-f','json','genesis-ci'),
    show:id=>call('server','show',id,'-f','json'),
    list:()=>call('server','list','-f','json'),
    remove:id=>call('server','delete',id)
  };
}
module.exports={client};
