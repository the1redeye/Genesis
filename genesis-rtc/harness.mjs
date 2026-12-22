import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
// Playwright is the trusted signalling and failure-injection harness.
// The owner receives no provider memory through a browser binding.
export async function installPool(browser,owner,origin,prefix='rtc',interruptAt=0){
  const size=prefix==='swapRtc'?9:7;
  const members=[],plan=[[0,1],[2,3],[4]];
  const interrupted=[];
  const close=async()=>Promise.allSettled(members.map(m=>m.context.close()));
  try{
    for(let i=0;i<size;i++){
      const context=await browser.newContext();
      const m={id:randomUUID(),context};members.push(m);
      m.page=await context.newPage();
      await m.page.goto(origin+'/genesis-rtc/peer.html');
      if(interruptAt&&[2,3].includes(i)){
        await m.page.exposeFunction('storedWithoutReply',async evidence=>{
          interrupted.push({id:m.id,...evidence});
          if(interrupted.length===2){
            await Promise.all([2,3].map(j=>members[j].context.close()));
          }
        });
        await m.page.evaluate(threshold=>{
          let previous=0;
          const send=RTCDataChannel.prototype.send;
          RTCDataChannel.prototype.send=function(data){
            if(data[4]===4){
              const slots=window.provider.stats.slots;
              if(previous>=threshold){
                // Shards are already in the provider map. Terminate the
                // browser contexts before either readback reaches the owner.
                window.storedWithoutReply({previous,slots,count:(data.length-5)/1366});
                return;
              }
              previous=slots;
            }
            return send.call(this,data);
          };
        },interruptAt);
      }
    }
    assert.equal(new Set([owner.context(),...members.map(m=>m.context)]).size,size+1);
    await owner.exposeFunction(prefix+'Ids',()=>members.map(m=>m.id));
    await owner.exposeFunction(prefix+'Signal',async(id,offer)=>{
      const m=members.find(x=>x.id===id);
      assert.ok(m&&offer.type==='offer');
      // Re-answer keeps the provider object/slot maps so an unexpected
      // channel drop can replay outstanding puts and gets.
      m.used=true;
      return m.page.evaluate(async offer=>{
        const {answer}=await import('/genesis-rtc/transport.mjs');
        const prior=window.provider?.retain?.()||null;
        try{window.provider?.close?.();}catch{}
        window.provider=await answer(offer,prior);return window.provider.description;
      },offer);
    });
    await owner.exposeFunction(prefix+'Drop',async indices=>{
      assert.deepEqual(indices,plan.shift());
      return Promise.all(indices.map(async i=>{
        const m=members[i];
        await m.context.close();assert.ok(m.page.isClosed());return m.id;
      }));
    });
    // Close only the provider data channel. The browser context stays up so
    // the client can re-signal and recover retained shard maps.
    await owner.exposeFunction(prefix+'ForceChannelClose',async id=>{
      const m=members.find(x=>x.id===id);
      assert.ok(m&&!m.page.isClosed());
      await m.page.evaluate(()=>{try{window.provider?.close?.();}catch{}});
      return id;
    });
    return {close,interrupted,members,async verify(stats,losses=4){
      assert.equal(stats.length,size);
      if(interruptAt){
        assert.equal(plan.length,2);
        assert.equal(interrupted.length,2);
        assert.deepEqual(interrupted.map(x=>x.id).sort(),members.slice(2,4).map(m=>m.id).sort());
        assert.ok(interrupted.every(x=>x.previous>=interruptAt&&x.count>0&&x.count===interrupted[0].count));
      }
      for(const [i,m] of members.entries()){
        assert.equal(m.id,stats[i].id);assert.ok(m.used);
        assert.equal(m.page.isClosed(),i<losses);
        assert.equal(!!stats[i].closed,i<losses);
        assert.ok(stats[i].gets>0&&stats[i].puts>0);
        if(i>=losses){
          const s=await m.page.evaluate(()=>window.provider.stats);
          if(size===9){
            assert.ok(s.slots>0&&s.slotReads>0&&s.slotWrites>0);
            assert.equal(s.slotReads,stats[i].slotReads);
            assert.equal(s.slotWrites,stats[i].slotWrites);
          }
          assert.ok(s.objects>0);assert.equal(s.gets,stats[i].gets);assert.equal(s.puts,stats[i].puts);
        }
      }
    }};
  }catch(e){await close();throw e;}
}
