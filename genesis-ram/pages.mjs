// A single owner's explicit page table. Only hashes and locations survive eviction.
import {sha256} from '../genesis-storage/disk.mjs';
export const PAGE=4096, WIDTH=Math.ceil(PAGE/3);
const rows=[[1,0,0],[0,1,0],[0,0,1],[1,1,1],[1,2,4]];
const must=(v,msg)=>{if(!v)throw Error(msg)};
function mul(a,b){
  let out=0;
  while(b){if(b&1)out^=a;b>>=1;a=(a<<1)^((a&128)?0x11d:0);}
  return out;
}
function combine(row,parts){
  const out=new Uint8Array(WIDTH);
  for(let i=0;i<3;i++)if(row[i])for(let j=0;j<WIDTH;j++)out[j]^=mul(row[i],parts[i][j]);
  return out;
}
export function encode(page){
  must(page instanceof Uint8Array&&page.length===PAGE,'Wrong page size');
  const bytes=new Uint8Array(3*WIDTH);bytes.set(page);
  const parts=[0,1,2].map(i=>bytes.subarray(i*WIDTH,(i+1)*WIDTH));
  return [...parts,combine(rows[3],parts),combine(rows[4],parts)];
}
export function decode(shards){
  must(shards.length===3&&new Set(shards.map(s=>s.index)).size===3,'Need three distinct shards');
  const matrix=shards.map(({index,data},i)=>{
    must(Number.isInteger(index)&&rows[index]&&data instanceof Uint8Array&&data.length===WIDTH,'Invalid shard');
    return [...rows[index],...rows[i]];
  });
  // Invert the selected generator rows in GF(256).
  for(let i=0;i<3;i++){
    const k=matrix.findIndex((r,j)=>j>=i&&r[i]);must(k>=0,'Singular matrix');
    [matrix[i],matrix[k]]=[matrix[k],matrix[i]];
    let inv=1;while(mul(matrix[i][i],inv)!==1)inv++;
    matrix[i]=matrix[i].map(x=>mul(x,inv));
    for(let j=0;j<3;j++)if(j!==i){
      const factor=matrix[j][i];
      matrix[j]=matrix[j].map((x,c)=>x^mul(factor,matrix[i][c]));
    }
  }
  const bytes=new Uint8Array(3*WIDTH);
  matrix.forEach((r,i)=>bytes.set(combine(r.slice(3),shards.map(s=>s.data)),i*WIDTH));
  return bytes.slice(0,PAGE);
}
function placement(peers){
  must(peers.length===5&&new Set(peers.map(p=>p.id)).size===5,'Need five distinct RAM peers');
  return [...peers];
}
async function verified(peer,hash){
  const data=await peer.get(hash);
  must(data.length===WIDTH&&await sha256(data)===hash,'Wrong shard digest');
  return data;
}
export function createPager(initial,count){
  must(Number.isSafeInteger(count)&&count>0&&count<=65536,'Invalid page count');
  let peers=placement(initial),tail=Promise.resolve();
  const table=new Map();
  function serial(action){const result=tail.then(action);tail=result.catch(()=>{});return result;}
  function bounds(n){must(Number.isInteger(n)&&n>=0&&n<count,'Page out of bounds');}
  async function stage(page,targets){
    const shards=encode(page);
    const hashes=await Promise.all(shards.map(async(data,i)=>{
      const hash=await sha256(data);
      await targets[i].put(hash,data);await verified(targets[i],hash);return hash;
    }));
    return {hashes,digest:await sha256(page)};
  }
  async function restore(entry){
    const results=await Promise.allSettled(peers.map(async(p,index)=>({index,data:await verified(p,entry.hashes[index])})));
    const valid=results.filter(x=>x.status==='fulfilled').map(x=>x.value);
    must(valid.length>=3,'Insufficient verified memory shards');
    const page=decode(valid.slice(0,3));
    must(await sha256(page)===entry.digest,'Reconstructed page digest mismatch');
    return page;
  }
  return {
    write(n,bytes){
      bounds(n);must(bytes instanceof Uint8Array&&bytes.length===PAGE,'Wrong page size');
      const copy=Uint8Array.from(bytes);
      return serial(async()=>{
        const entry=await stage(copy,peers);
        entry.version=(table.get(n)?.version||0)+1;
        table.set(n,entry);return entry.version;
      });
    },
    read(n){bounds(n);return serial(()=>table.has(n)?restore(table.get(n)):new Uint8Array(PAGE));},
    repair(replacements){
      const next=placement(replacements);
      return serial(async()=>{
        for(const entry of table.values()){
          const staged=await stage(await restore(entry),next);
          must(staged.digest===entry.digest&&staged.hashes.every((h,i)=>h===entry.hashes[i]),'Repair changed page');
        }
        peers=next;return table.size;
      });
    }
  };
}
