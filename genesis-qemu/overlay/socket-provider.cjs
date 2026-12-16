/* Test-only loopback transport: one actual OS process per independent cache. */
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const fixture=fs.readFileSync(path.join(__dirname,'test_iso_v144.cjs'),'utf8').split('async function v144SelfTest()')[0];
const {BootCache}=new Function(fixture+';return {BootCache};')();
const cache=new BootCache();cache.enable(true);
const auth=process.env.GENESIS_TEST_RPC_TOKEN, allowedOrigin=process.env.GENESIS_TEST_ALLOWED_ORIGIN;
if(!auth||!process.send)throw Error('Must be launched as an isolated test peer');
const server=http.createServer(async (req,res)=>{
  res.setHeader('Content-Type','application/json');
  res.setHeader('Connection','close');
  const finish=(code,payload)=>{res.statusCode=code;res.end(JSON.stringify(payload));};
  // Only the test server's exact origin may perform cross-origin browser RPC.
  if(allowedOrigin&&req.headers.origin===allowedOrigin){
    res.setHeader('Access-Control-Allow-Origin',allowedOrigin);
    res.setHeader('Vary','Origin');
    res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');
    res.setHeader('Cross-Origin-Resource-Policy','cross-origin');
    if(req.method==='OPTIONS'&&req.url==='/rpc'){res.statusCode=204;return res.end();}
  }else if(req.headers.origin){
    return finish(403,{error:'Origin not allowed'});
  }
  if(req.method!=='POST'||req.url!=='/rpc'||req.headers.authorization!=='Bearer '+auth){
    return finish(403,{error:'Forbidden'});
  }
  try{
    const parts=[];let n=0;
    for await(const part of req){n+=part.length;if(n>24000)throw Error('Request too large');parts.push(part);}
    const {op,p}=JSON.parse(Buffer.concat(parts).toString('utf8'));
    const value=await cache.handle(op,p);
    finish(200,{value,pid:process.pid});
  }catch(e){finish(400,{error:e.message});}
});
server.listen(0,'127.0.0.1',()=>process.send({port:server.address().port,pid:process.pid}));
process.on('disconnect',()=>server.close(()=>process.exit(0)));
