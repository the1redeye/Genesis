// Only this fixed control page is visible to the gateway, never arbitrary RAM.
export function guestHTTP(control,serverPID,kernel){
  const data=new Uint8Array(control.buffer,control.byteOffset+32,1024);
  let active=false,previous=1;
  return async challenge=>{
    if(active||Atomics.load(control,5)!==0)throw Error('Guest gateway busy');
    if(!/^[a-f0-9]{32}$/.test(challenge)||Atomics.load(control,4)!==4)throw Error('Invalid request');
    active=true;
    try{
      data.set(new TextEncoder().encode(challenge));
      Atomics.store(control,6,0);
      Atomics.store(control,5,1);
      const until=performance.now()+12000;
      while(Atomics.load(control,5)!==2){
        if(performance.now()>until)throw Error('Guest HTTP timeout');
        await new Promise(r=>setTimeout(r,50));
      }
      const n=Atomics.load(control,6);
      if(n<1||n>=data.length)throw Error('Invalid guest response size');
      const raw=new TextDecoder('utf-8',{fatal:true}).decode(data.slice(0,n));
      const match=raw.match(/^HTTP\/1\.1 200 OK\r\nContent-Type: application\/json\r\nContent-Length: (\d+)\r\nConnection: close\r\n\r\n([^\r\n]+)$/);
      if(!match||new TextEncoder().encode(match[2]).length!==Number(match[1]))throw Error('Invalid guest HTTP framing');
      const body=JSON.parse(match[2]);
      if(body.challenge!==challenge||body.pid!==serverPID||body.kernel!==kernel||body.port!==8080||
         body.service!=='genesis-linux'||!Number.isSafeInteger(body.requests)||body.requests<=previous)
        throw Error('Guest HTTP verification failed');
      previous=body.requests;
      return body;
    }finally{
      if(Atomics.load(control,5)===2)Atomics.store(control,5,0);
      active=false;
    }
  };
}
