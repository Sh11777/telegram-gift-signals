import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {units} from './market.mjs';
import {portals} from './portals.mjs';
import {loadPortalsTrading} from './portals-trading.mjs';

const collectionId='00000000-0000-4000-8000-000000000001';
const giftId='00000000-0000-4000-8000-000000000002';
const offerId='00000000-0000-4000-8000-000000000003';
const backupId='00000000-0000-4000-8000-000000000004';
const directId='00000000-0000-4000-8000-000000000005';
const signal={collectionId,giftId,offerId,number:42,ask:'8',traits:{model:'M',backdrop:'B',symbol:'S'}};
const rules={extra:0n,min:0n,minRub:0n,cap:null,roi:0n};
const allowed=()=>true;
const pathFor=id=>'collection-offers/'+id+'/accept';
const json=(data,status=200)=>Response.json(data,{status});

function fixture(t, options = {}) {
  const dir=mkdtempSync(join(tmpdir(),'portals-trade-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'portals-trading.json'),JSON.stringify({
    enabled:true,maxBuyRub:'5000',budgetRub:'5000',minProfitRub:'10',reserveGram:'10',
    ...options.config,
  }));
  const events=[], calls=[], writes=[];
  let saleAttempted=false, simClock=0;
  const api=portals('fixture',async (url,req)=>{
    const path=url.pathname.slice('/partners/'.length);
    calls.push(path);
    const payload=req.body ? JSON.parse(req.body) : null;
    if (path === 'users/wallets/') return json({balance:options.balance ?? '20',frozen_funds:'0'});
    if (path === 'users/actions') return json({actions:options.actions ?? []});
    if (path === 'collection-offers/best') {
      assert.equal(req.method,'POST');
      assert.deepEqual(payload,{items:[{collection_id:collectionId,model:'M',backdrop:'B',symbol:'S'}]});
      const id=saleAttempted ? backupId : offerId;
      const bid=saleAttempted ? options.backup : (options.bid ?? '9');
      return json({items:[{...payload.items[0],offer:bid ? {
        id,collection_id:collectionId,status:'pending',amount:bid,available_nfts:1,
      } : null}]});
    }
    if (path === 'offers/nft/'+giftId) {
      return json({nft:{id:giftId,collection_id:collectionId,status:'unlisted'},
        offers:options.direct ? [{id:directId,nft_id:giftId,status:'pending',amount:options.direct}] : []});
    }
    writes.push({path,payload});
    if (path === 'nfts') {
      if (options.buyTimeout) throw Error('timed out');
      return json({total_requested:1,total_purchased:1,total_spent:'8',
        purchase_results:[{id:giftId,status:'success'}]});
    }
    assert.match(path,/\/accept$/);
    saleAttempted=true;
    const status=path===pathFor(offerId) ? options.saleStatus : undefined;
    return status ? json({},status) : new Response(null,{status:204});
  },1100,async ms=>{simClock+=ms;},()=>simClock);
  const cat={data:{collections:[{id:collectionId}]},fee:units('0.02'),rates:{RUB:'65',asOf:Date.now()}};
  const reload=()=>loadPortalsTrading(dir,api,(_type,event)=>events.push(event),{
    notifyWaiting:options.notifyWaiting,
  });
  const stored=()=>JSON.parse(readFileSync(join(dir,'portals-positions.json'),'utf8'));
  return {reload,cat,events,calls,writes,stored};
}

test('buys at the expected price, accepts the original offer and logs the net result',async t=>{
  const f=fixture(t);
  assert.equal(await f.reload().trade(signal,f.cat,rules,allowed),true);
  assert.deepEqual(f.writes,[
    {path:'nfts',payload:{nft_details:[{id:giftId,price:'8'}]}},
    {path:pathFor(offerId),payload:{amount:'9',nft_ids:[giftId]}},
  ]);
  assert.equal(f.events.at(-1).profit,'0.82');
  assert.deepEqual(f.stored(),[]);
});

test('if the original offer disappears, sells to the highest available buyer even at a loss',async t=>{
  const f=fixture(t,{saleStatus:404,backup:'7',direct:'7.5'});
  await f.reload().trade(signal,f.cat,rules,allowed);
  assert.deepEqual(f.writes.at(-1),{path:'offers/'+directId+'/accept',payload:{amount:'7.5'}});
  assert.equal(f.events.at(-1).profit,'-0.65');
});

test('preserves pending sales across restarts when there is no replacement buyer',async t=>{
  const notices=[];
  const options={saleStatus:404,notifyWaiting:async gift=>notices.push(gift.giftId)};
  const f=fixture(t,options);
  await f.reload().trade(signal,f.cat,rules,allowed);
  assert.equal(f.stored()[0].phase,'owned');
  await f.reload().resume(f.cat,allowed);
  assert.deepEqual(notices,[giftId]);
  assert.equal(f.events.filter(event=>event.status==='waiting-offer').length,1);
  options.backup='7';
  await f.reload().resume(f.cat,allowed);
  assert.equal(f.writes.filter(write=>write.path==='nfts').length,1);
  assert.equal(f.writes.at(-1).path,pathFor(backupId));
  assert.equal(f.events.at(-1).profit,'-1.14');
});

test('blocks buys below the profit floor or above the all-in limits or reserve',async t=>{
  for (const [options,cfg] of [
    [{bid:'8.2'},rules],
    [{config:{maxBuyRub:'550'}},{...rules,extra:units('0.5')}],
    [{config:{budgetRub:'519'}},rules],
    [{balance:'17.9'},rules],
  ]) {
    const f=fixture(t,options);
    await f.reload().trade(signal,f.cat,cfg,allowed);
    assert.deepEqual(f.writes,[]);
  }
});

test('never retries an uncertain buy and retains its budget reservation',async t=>{
  const f=fixture(t,{buyTimeout:true});
  await assert.rejects(f.reload().trade(signal,f.cat,rules,allowed),/тайм-аут/);
  assert.equal(f.stored()[0].phase,'buying');
  const trader=f.reload();
  await trader.resume(f.cat,allowed);
  await trader.trade(signal,f.cat,rules,allowed);
  assert.equal(f.writes.length,1);
  assert.ok(f.calls.includes('users/actions'));
});

test('records the actual time of a buy recovered from the account history',async t=>{
  const options={buyTimeout:true};
  const f=fixture(t,options);
  await assert.rejects(f.reload().trade(signal,f.cat,rules,allowed),/тайм-аут/);
  const [position]=f.stored();
  const occurredAt=position.startedAt+10;
  options.actions=[{type:'purchase',nft_id:giftId,created_at:new Date(occurredAt).toISOString(),
    initiator_user_id:123,amount:'8'}];
  await f.reload().resume(f.cat,allowed);
  assert.equal(f.writes.filter(write=>write.path==='nfts').length,1);
  const entry=f.events.find(event=>event.status==='bought');
  assert.equal(entry.occurredAt,occurredAt);
  assert.equal(entry.recovered,true);
  assert.equal(f.events.at(-1).tradeId,entry.tradeId);
});

test('never resends an uncertain sale and closes it from the account history',async t=>{
  const options={saleStatus:500};
  const f=fixture(t,options);
  await f.reload().trade(signal,f.cat,rules,allowed);
  const [position]=f.stored();
  assert.equal(position.phase,'selling');
  options.actions=[{type:'purchase',nft_id:giftId,created_at:new Date(position.saleAt+10).toISOString(),
    target_user_id:123,amount:'9'}];
  await f.reload().resume(f.cat,allowed);
  assert.deepEqual(f.stored(),[]);
  assert.equal(f.writes.length,2);
  assert.equal(f.events.at(-1).recovered,true);
});
