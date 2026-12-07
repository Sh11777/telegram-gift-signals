import test from 'node:test';
import assert from 'node:assert/strict';
import {eventGiftKey, giftNotifications} from './gift-history.mjs';

const oldLead = {type:'lead',text:'Предварительная связка · Bow Tie #10\nКупить · Bubble',
  bidUrl:'https://t.me/example_bot?start=bid_example'};
const portal = {type:'signal',code:'s1',notify:true,signal:{name:'Bow-Tie',number:10,giftId:'lot'}};
const key=eventGiftKey(portal);

test('one gift across venues and changed terms, another gift number still gets delivered', async () => {
  const notices=giftNotifications(()=>{});
  notices.restore(oldLead);
  assert.equal(notices.has(key),true);
  let count=0;
  const deliver=async()=>{count++;};
  assert.equal(await notices.send(key,deliver),false);
  const different=eventGiftKey({type:'lead',collection:'Bow Tie',number:11});
  assert.deepEqual(await Promise.all([notices.send(different,deliver),notices.send(different,deliver)]),[true,false]);
  assert.equal(count,1);
});

test('legacy delivery receipts count, CLI observations and unsent alerts do not', async () => {
  const notices=giftNotifications(()=>{});
  notices.restore({...oldLead,bidUrl:'https://t.me/portals/market?startapp=collection-xyz'});
  notices.restore(portal);
  notices.restore({type:'lead',collection:'Bow Tie',number:10,notify:false});
  assert.equal(await notices.send(key,async()=>{}),true);
  const restored=giftNotifications(()=>{});
  restored.restore(portal);
  restored.restore({type:'sent',code:'s1'});
  assert.equal(await restored.send(key,assert.fail),false);
});

test('an ambiguous send is not repeated after restart; confirmed refusal permits another attempt', async () => {
  const history=[];
  const create=()=>giftNotifications((type,fields)=>history.push({type,...fields}));
  const notices=create();
  await assert.rejects(notices.send(key,async()=>{throw Error('timeout');}));
  const other='bowtie/2';
  await assert.rejects(notices.send(other,async()=>{throw Object.assign(Error('rejected'),{telegramRejected:true});}));
  const restarted=create();
  history.forEach(e=>restarted.restore(e));
  assert.equal(await restarted.send(key,assert.fail),false);
  assert.equal(await restarted.send(other,async()=>{}),true);
});
