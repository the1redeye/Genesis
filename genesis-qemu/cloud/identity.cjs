'use strict';
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const keys=['projectId','ownerId','readerId'];
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
// The host selects a path inside a private directory. No credentials on disk.
function identity(file){
  const fresh=Object.fromEntries(keys.map(k=>[k,randomUUID()]));
  if(!file)return fresh;
  try{
    fs.writeFileSync(file,JSON.stringify(fresh),{flag:'wx',mode:0o600});
    return fresh;
  }catch(e){if(e.code!=='EEXIST')throw e;}
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.size>1024)throw Error('Invalid identity file');
  const data=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!data||Object.keys(data).length!==3||new Set(Object.values(data)).size!==3||
    !keys.every(k=>typeof data[k]==='string'&&uuid.test(data[k])))throw Error('Invalid identity file');
  return data;
}
module.exports={identity};
