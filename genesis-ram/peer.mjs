// Volatile loopback lab peer. No disk or persistent backing.
import http from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {sha256} from '../genesis-storage/disk.mjs';
import {WIDTH} from './pages.mjs';
const token=process.env.RAM_TOKEN,allowedOrigin=process.env.RAM_ORIGIN;
if(!token||token.length<32||!allowedOrigin)throw Error('Missing RAM configuration');
const pages=new Map(),limit=128;
const authorised=value=>{
  const a=Buffer.from(value||''),b=Buffer.from('Bearer '+token);
  return a.length===b.length&&timingSafeEqual(a,b);
};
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
  const hash=match[1];
  try{
    if(req.method==='GET'){
      const bytes=pages.get(hash);if(!bytes)return finish(404);
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':bytes.length,'Cache-Control':'no-store'});
      return res.end(bytes);
    }
    if(req.method!=='PUT')return finish(405);
    const claimed=Number(req.headers['content-length']);
    if(!Number.isSafeInteger(claimed)||claimed!==WIDTH)return finish(413);
    let n=0;const chunks=[];
    for await(const chunk of req){n+=chunk.length;if(n>claimed)return finish(413);chunks.push(chunk);}
    if(n!==claimed)return finish(400);
    const data=Buffer.concat(chunks,n);
    if(await sha256(data)!==hash)return finish(422);
    if(!pages.has(hash)&&pages.size>=limit)return finish(507);
    pages.set(hash,data);
    return finish(204);
  }catch(e){return finish(e.code==='ENOENT'?404:500);}
});
server.listen(0,'127.0.0.1',()=>process.send?.({pid:process.pid,port:server.address().port}));
