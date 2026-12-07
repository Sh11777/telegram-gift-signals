import test from 'node:test';
import assert from 'node:assert/strict';
import {ygiftQuotes,ygiftMarket} from './ygift.mjs';
import {telegramListingBook} from './telegram-market.mjs';

const now=Date.now(),name='Toy Bear';
const listing={marketplace:'Telegram',gift:'Toy Bear #17',number:17,url:'https://t.me/nft/ToyBear-17',
  model:'Ice',price_ton:2.5,price_stars:null,price:{ton:1},last_seen_at:new Date(now-5000).toISOString()};
const data={collection:name,listings:[listing],other_marketplaces:[{marketplace:'Portals',price_ton:1}]};
test('Ygift accepts only recent numbered asks at the original price',()=>{
  const [q]=ygiftQuotes(data,name,now);
  assert.equal(q.price,'2.5');assert.equal(q.side,'ask');assert.equal(q.traits.model,'Ice');
  for(const patch of [{last_seen_at:new Date(now-300000).toISOString()},{price_ton:null},
    {marketplace:'Portals'},{gift:'Toy Bear #18'},{number:18},{url:'https://other.example/'},
    {price_ton:0},{last_seen_at:'bad'}]){
    assert.deepEqual(ygiftQuotes({...data,listings:[{...listing,...patch}]},name,now),[]);
  }
  const book=telegramListingBook();
  book.update({type:'event',market:'telegram',event:'delisting',gift:{slug:'ToyBear',num:17},at:new Date(now).toISOString()},now);
  assert.equal(book.conflicts(q),true);
});
test('Ygift rechecks by exact serial and refuses a changed price',async()=>{
  const [q]=ygiftQuotes(data,name,now);
  const yg=ygiftMarket(async(url,opts)=>{
    const {params,id}=JSON.parse(opts.body);
    assert.equal(url,'https://ygift.app/mcp');assert.equal(params.name,'where_to_buy');
    assert.deepEqual(params.arguments,{collection:name,number:17,limit:1});
    return Response.json({id,result:{structuredContent:{...data,listings:[{...listing,price_ton:3}]}}});
  });
  assert.equal(await yg.current(q),null);
});
test('Ygift respects server cooldown',async()=>{
  let calls=0;
  const yg=ygiftMarket(async()=>{calls++;return new Response('',{status:429});});
  await assert.rejects(yg.read(name),/429/);await assert.rejects(yg.read(name),/пауза/);
  assert.equal(calls,1);
});
