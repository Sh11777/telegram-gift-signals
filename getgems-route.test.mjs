import assert from 'node:assert/strict';
import test from 'node:test';
import {getgemsRouteMonitor} from './getgems-route.mjs';
import {units} from './market.mjs';

const collection={id:'00000000-0000-4000-8000-000000000001',name:'Toy Bear'};
const originalId='00000000-0000-4000-8000-000000000002';
const backupId='00000000-0000-4000-8000-000000000003';
const match={
  ask:{id:'nft',saleId:'sale',number:42,feed:'ton-sale',venue:'getgems',currency:'TON',price:'8',traits:{model:'A',backdrop:'B'}},
  bid:{id:originalId,source:'Portals',currency:'GRAM',price:'9',saleFee:units('0.02')},
};
const cfg={extra:units('0.1'),cap:null,min:0n,minRub:units('10'),roi:0n};
const limits={maxBuyRub:'5000',budgetRub:'5000',minProfitRub:'10'};
const allowed=()=>true;
const rates={RUB:'100'};
const offer=(id,amount,scope = {})=>({id,amount,bid:units(amount),scope});

test('samples the original and backup offers and records the actual observation time',async ()=>{
  let time=0;
  const events=[];
  const gather=getgemsRouteMonitor((type,event)=>events.push({...event,type,at:time}),limits,()=>time);
  gather.track(collection,match,cfg,rates);
  gather.track(collection,match,cfg,rates);
  assert.equal(events.length,1);
  assert.equal(events[0].transferAllowanceGram,'0.62');

  time=19000;
  await gather.check(async id=>{
    assert.equal(id,collection.id);
    return [offer(originalId,'9'),offer(backupId,'12',{models:['X']})];
  },allowed);
  assert.deepEqual(events[1],{key:'sale/8',at:19000,type:'getgems-route-check',checkpointSeconds:15,
    elapsedSeconds:19,originalAmount:'9',bestAmount:'9',originalPriceUnchanged:true,transferAllowanceGram:'0.62'});

  time=35000;
  await gather.check(async()=>[offer(backupId,'8.1')],allowed);
  assert.equal(events[2].originalAmount,null);
  assert.equal(events[2].bestAmount,'8.1');
  assert.equal(events[2].transferAllowanceGram,'-0.262');

  time=61000;
  await gather.check(async()=>[],allowed);
  assert.equal(events[3].bestAmount,null);
  assert.equal(events[3].transferAllowanceGram,null);
});

test('uses the tighter purchase cap and keeps previously observed lots out of the sample',async ()=>{
  const events=[];
  const record=(type,event)=>events.push({...event,type,at:1000});
  const monitor=getgemsRouteMonitor(record,{...limits,budgetRub:'825'},()=>1000);
  monitor.track(collection,match,cfg,rates);
  assert.equal(events[0].transferAllowanceGram,'0.15');
  monitor.track(collection,{...match,ask:{...match.ask,saleId:'other'}},{...cfg,cap:units('8')},rates);
  monitor.track(collection,{...match,ask:{...match.ask,saleId:'bubble',venue:'bubble'}},cfg,rates);
  const restarted=getgemsRouteMonitor(record,limits,()=>2000);
  restarted.restore(events[0]);
  restarted.track(collection,match,cfg,rates);
  assert.equal(events.length,1);
});

test('a late sample is assigned to the time actually reached',async ()=>{
  let time=0;
  const events=[];
  const monitor=getgemsRouteMonitor((type,event)=>events.push({...event,type}),limits,()=>time);
  monitor.track(collection,match,cfg,rates);
  time=61000;
  await monitor.check(async()=>[offer(originalId,'9')],allowed);
  assert.deepEqual(events.slice(1).map(event=>event.checkpointSeconds),[60]);
});
