import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {meetsRubleFloor,units,settings,crossSettings} from './market.mjs';
import {compareQuotes} from './cross-market.mjs';
import {inspect,recheck,catalog} from './portals.mjs';
import {demoApi} from './demo.mjs';
const cfg=settings({...JSON.parse(readFileSync(new URL('./settings.json',import.meta.url))),minProfitRub:'20',minProfitGram:'0',minReturnPercent:'0',extraCostGram:'0'});
test('20 RUB inclusive; exact comparison before display rounding; unknown FX rejected',()=>{
  for(const currency of ['GRAM','TON']){
    assert.equal(meetsRubleFloor('0.199999999',currency,{RUB:'100'},cfg.minRub),false);
    assert.equal(meetsRubleFloor('0.2',currency,{RUB:'100'},cfg.minRub),true);
    assert.equal(meetsRubleFloor('0.2',currency,{RUB:'99.99'},cfg.minRub),false);
    assert.equal(meetsRubleFloor('100',currency,{},cfg.minRub),false);
  }
  assert.equal(meetsRubleFloor('19.999999999','RUB',{},cfg.minRub),false);
  assert.equal(meetsRubleFloor('20','RUB',{},cfg.minRub),true);
  assert.equal(meetsRubleFloor('0.1','USD',{RUB:'100',USD:'0.5'},cfg.minRub),true);
  assert.equal(meetsRubleFloor('100','USD',{RUB:'100'},cfg.minRub),false);
  assert.equal(meetsRubleFloor('-1','RUB',{},cfg.minRub),false);
});
test('Portals filters after fees, including the final recheck',async()=>{
  const {data,fee}=await catalog(demoApi),c=data.collections[0];
  const apiWithPrice=price=>async(path,params)=>{
    const data=await demoApi(path,params);
    if(path==='nfts/search')data.results=data.results.map(g=>({...g,price}));
    return data;
  };
  const exact=await inspect(apiWithPrice('19.4'),c,cfg,fee,0,()=>false,{RUB:'100'});
  assert.equal(exact.signal.profit,'0.2');
  const below=await inspect(apiWithPrice('19.400000001'),c,cfg,fee,0,()=>false,{RUB:'100'});
  assert.equal(below.signal,null);
  assert.equal(await recheck(apiWithPrice('19.400000001'),exact.signal,cfg,fee,{RUB:'100'}),null);
  assert.equal((await inspect(apiWithPrice('19.4'),c,cfg,fee,0)).signal,null);
});
test('An unseen Portals gift wins over a previously notified top spread',async()=>{
  const {data,fee}=await catalog(demoApi),c=data.collections[0];
  const api=async(path,params)=>{
    const result=await demoApi(path,params);
    for(const g of result.results||[])if(g.external_collection_number===43){
      g.attributes.find(a=>a.type==='backdrop').value='Black';
      g.price='19.599999999';
    }
    return result;
  };
  const r=await inspect(api,c,{...cfg,minRub:0n},fee,0,()=>false,{},s=>s.number===42);
  assert.equal(r.signal.number,43);
  assert.equal(r.signal.profit,'0.000000001');
});
test('External deals filter net RUB, not gross difference before fees',()=>{
  const now=Date.now();
  const ask={side:'ask',source:'Telegram @seller',collection:'Gift',number:1,traits:{},url:'https://t.me/seller/1',price:'100',currency:'RUB',seenAt:now};
  const bid={side:'bid',source:'Telegram @buyer',collection:'Gift',number:null,traits:{},url:'https://t.me/buyer/1',price:'125',currency:'RUB',seenAt:now,saleFee:units('0.04')};
  assert.equal(compareQuotes(ask,bid,cfg,{},now).room,'20');
  assert.equal(compareQuotes(ask,{...bid,price:'124.99'},cfg,{},now),null);
  assert.equal(compareQuotes({...ask,price:'1',currency:'GRAM'},{...bid,price:'1.2',currency:'GRAM',saleFee:0n},cfg,{RUB:'100'},now).room,'0.2');
  assert.equal(compareQuotes({...ask,price:'1',currency:'GRAM'},{...bid,price:'1.2',currency:'GRAM',saleFee:0n},cfg,{},now),null);
});
test('Остаток от 10 ₽ до округления только для внешних связок',()=>{
  const base=settings({...JSON.parse(readFileSync(new URL('./settings.json',import.meta.url))),minProfitRub:'0',minLeadRub:'10'});
  const now=Date.now(),ask={side:'ask',source:'Fragment',collection:'Gift',number:1,traits:{},url:'https://fragment.com/gift/gift-1',price:'9.7',currency:'TON',seenAt:now};
  const bid={side:'bid',source:'Portals',collection:'Gift',traits:{},url:'https://t.me/portals',price:'10',currency:'TON',seenAt:now,saleFee:units('0.02')};
  const check=(price,rates)=>compareQuotes({...ask,price},bid,crossSettings(base),rates,now);
  assert.equal(check('9.7',{RUB:'100'}).room,'0.1');
  assert.equal(check('9.700000001',{RUB:'100'}),null);
  assert.equal(check('9.7',{}),null);
  assert.equal(base.minRub,0n);
  assert.equal(crossSettings(cfg).minRub,units('20'));
});
