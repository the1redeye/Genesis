import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
// Playwright is the trusted signalling and failure-injection harness.
// The owner receives no provider memory through a browser binding.
export async function installPool(browser,owner,origin){
  const members=[],plan=[[0,1],[2,3],[4]];
  const close=async()=>Promise.allSettled(members.map(m=>m.context.close()));
  try{
    for(let i=0;i<7;i++){
      const context=await browser.newContext();
      const m={id:randomUUID(),context};members.push(m);
      m.page=await context.newPage();
      await m.page.goto(origin+'/genesis-rtc/peer.html');
    }
    assert.equal(new Set([owner.context(),...members.map(m=>m.context)]).size,8);
    await owner.exposeFunction('rtcIds',()=>members.map(m=>m.id));
    await owner.exposeFunction('rtcSignal',async(id,offer)=>{
      const m=members.find(x=>x.id===id);
      assert.ok(m&&!m.used&&offer.type==='offer');m.used=true;
      return m.page.evaluate(async offer=>{
        const {answer}=await import('/genesis-rtc/transport.mjs');
        window.provider=await answer(offer);return window.provider.description;
      },offer);
    });
    await owner.exposeFunction('rtcDrop',async indices=>{
      assert.deepEqual(indices,plan.shift());
      return Promise.all(indices.map(async i=>{
        const m=members[i];
        await m.context.close();assert.ok(m.page.isClosed());return m.id;
      }));
    });
    return {close,async verify(stats,losses=4){
      assert.equal(stats.length,7);
      for(const [i,m] of members.entries()){
        assert.equal(m.id,stats[i].id);assert.ok(m.used);
        assert.equal(m.page.isClosed(),i<losses);
        assert.equal(!!stats[i].closed,i<losses);
        assert.ok(stats[i].gets>0&&stats[i].puts>0);
        if(i>=losses){
          const s=await m.page.evaluate(()=>window.provider.stats);
          assert.ok(s.objects>0);assert.equal(s.gets,stats[i].gets);assert.equal(s.puts,stats[i].puts);
        }
      }
    }};
  }catch(e){await close();throw e;}
}
