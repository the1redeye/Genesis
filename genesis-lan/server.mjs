import {createServer} from 'node:https';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const allowed=['genesis-lan/index.html','genesis-lan/recovery.mjs','genesis-lan/app.mjs','genesis-rtc/transport.mjs',
  'genesis-ram/pages.mjs','genesis-ram/capacity.mjs','genesis-storage/disk.mjs'];
const files=new Map(allowed.map(name=>['/'+name,readFileSync(new URL('../'+name,import.meta.url))]));
const secret=()=>randomBytes(24).toString('base64url');
export function lab({key,cert,origin,count=1}){
  const url=new URL(origin);
  if(url.protocol!=='https:'||url.origin!==origin||![1,2,7].includes(count))throw Error('Expected an HTTPS origin and one, two or seven providers');
  const owner=secret(),members=Array.from({length:count},()=>({token:secret()}));
  const deadline=Date.now()+15*60*1000;
  const server=createServer({key,cert},async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
    const end=(code,data)=>{res.writeHead(code);res.end(data);};
    if(req.headers.host!==url.host)return end(403);
    const path=req.url==='/'?'/genesis-lan/index.html':req.url;
    if(req.method==='GET'&&files.has(path)){
      res.setHeader('Content-Type',path.endsWith('html')?'text/html':'text/javascript');
      return end(200,files.get(path));
    }
    if(req.method!=='POST'||req.url!=='/signal'||req.headers.origin!==origin)return end(403);
    if(Date.now()>deadline)return end(410);
    const auth=req.headers.authorization;
    const host=auth==='Bearer '+owner;
    const member=members.find(m=>auth==='Bearer '+m.token);
    if(!host&&!member)return end(401);
    try{
      const chunks=[];let size=0;
      for await(const c of req){size+=c.length;if(size>32768)return end(413);chunks.push(c);}
      const {index,description}=JSON.parse(Buffer.concat(chunks));
      const m=host?members[index]:member;
      if(host&&(!Number.isInteger(index)||!m))return end(400);
      const write=host?'offer':'answer',read=host?'answer':'offer';
      if(description){
        if(description.type!==write||typeof description.sdp!=='string'||!description.sdp.startsWith('v=0'))return end(400);
        if((m[write]&&m[write].sdp!==description.sdp)||(!host&&!m.offer))return end(409);
        m[write]={type:write,sdp:description.sdp};
      }
      res.setHeader('Content-Type','application/json');
      end(200,JSON.stringify({description:m[read]||null,index:members.indexOf(m),count}));
    }catch{end(400);}
  });
  return {server,links:[origin+'/#owner-'+count+'-'+owner,...members.map(m=>origin+'/#peer-'+m.token)]};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const [origin,keyFile,certFile,n='1']=process.argv.slice(2);
  if(!certFile)throw Error('Usage: node genesis-lan/server.mjs https://HOST:8443 key.pem cert.pem [1|2|7]');
  const {server,links}=lab({origin,key:readFileSync(keyFile),cert:readFileSync(certFile),count:Number(n)});
  server.listen(Number(new URL(origin).port||443),new URL(origin).hostname,()=>{
    console.log('Private links expire in 15 minutes. Keep each link on its assigned device.');
    links.forEach((link,i)=>console.log(i?'Provider '+i:'Owner',link));
  });
}
