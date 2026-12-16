// Independent durable demo provider: immutable content-addressed objects.
// An acknowledgement follows atomic install, verification, and fsync.
import http from 'node:http';
import path from 'node:path';
import {mkdir,open,link,unlink} from 'node:fs/promises';
import {randomUUID,timingSafeEqual} from 'node:crypto';
import {sha256,MAX_OBJECT_SIZE} from './disk.mjs';
const dir=path.resolve(process.env.GENESIS_DISK_DIR||'');
const token=process.env.GENESIS_DISK_TOKEN,allowedOrigin=process.env.GENESIS_DISK_ALLOWED_ORIGIN;
if(!process.env.GENESIS_DISK_DIR||!token||token.length<32)throw Error('Provider configuration required');
await mkdir(dir,{recursive:true,mode:0o700});
const authorised=value=>{
  const a=Buffer.from(value||''),b=Buffer.from('Bearer '+token);
  return a.length===b.length&&timingSafeEqual(a,b);
};
async function getVerified(file,hash){
  const f=await open(file,'r');try{
    const st=await f.stat();
    if(!st.isFile()||st.size>MAX_OBJECT_SIZE)throw Error('Invalid object size');
    const data=await f.readFile();
    if(await sha256(data)!==hash)throw Error('Object digest mismatch');
    return data;
  }finally{await f.close();}
}
async function persist(file,hash,data){
  const tmp=path.join(dir,'.tmp-'+randomUUID());
  try{
    const f=await open(tmp,'wx',0o600);
    try{await f.writeFile(data);await f.sync();}finally{await f.close();}
    try{await link(tmp,file);}catch(e){if(e.code!=='EEXIST')throw e;}
    // Never replace an existing different/corrupt object.
    await getVerified(file,hash);
    const d=await open(dir,'r');try{await d.sync();}finally{await d.close();}
  }finally{await unlink(tmp).catch(()=>{});}
}
const server=http.createServer(async(req,res)=>{
  const finish=code=>{res.writeHead(code,{'Content-Length':'0'});res.end();};
  const origin=req.headers.origin;
  if(origin){
    if(!allowedOrigin||origin!==allowedOrigin)return finish(403);
    res.setHeader('Access-Control-Allow-Origin',allowedOrigin);
    res.setHeader('Cross-Origin-Resource-Policy','cross-origin');
    res.setHeader('Vary','Origin');
    if(req.method==='OPTIONS'){
      res.setHeader('Access-Control-Allow-Methods','GET, PUT, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers','authorization, content-type');
      return finish(204);
    }
  }
  if(!authorised(req.headers.authorization))return finish(401);
  const match=/^\/objects\/([a-f0-9]{64})$/.exec(req.url);
  if(!match)return finish(404);
  const hash=match[1],file=path.join(dir,hash);
  try{
    if(req.method==='GET'){
      const bytes=await getVerified(file,hash);
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':bytes.length,'Cache-Control':'no-store'});
      return res.end(bytes);
    }
    if(req.method!=='PUT')return finish(405);
    const claimed=Number(req.headers['content-length']);
    if(!Number.isSafeInteger(claimed)||claimed<0||claimed>MAX_OBJECT_SIZE)return finish(413);
    let n=0;const chunks=[];
    for await(const chunk of req){n+=chunk.length;if(n>MAX_OBJECT_SIZE||n>claimed)return finish(413);chunks.push(chunk);}
    if(n!==claimed)return finish(400);
    const data=Buffer.concat(chunks,n);
    if(await sha256(data)!==hash)return finish(422);
    await persist(file,hash,data);
    return finish(204);
  }catch(e){return finish(e.code==='ENOENT'?404:500);}
});
server.listen(0,'127.0.0.1',()=>process.send?.({pid:process.pid,port:server.address().port}));
