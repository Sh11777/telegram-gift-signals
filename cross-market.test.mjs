import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compareQuotes, crossForCollection, decodeBid, portalBidQuote} from './cross-market.mjs';
import {evaluate,settings,units,queriesFor,rubleSummary} from './market.mjs';
import {demoApi} from './demo.mjs';
import {signalButtons} from './telegram.mjs';
import {catalog,offersFor} from './portals.mjs';

const cfg=settings({...JSON.parse(readFileSync(new URL('./settings.json',import.meta.url))),minProfitRub:'0'});
const now=Date.now();
test('Свежий продавец Portals и покупатель из чата проходят повторную проверку по отдельности',async()=>{
  const {data,fee}=await catalog(demoApi),c=data.collections[0];
  const [gift]=(await demoApi('nfts/search')).results;
  const buyer={side:'bid',source:'Telegram @buyer',collection:c.name,number:42,traits:{},price:'25',
    currency:'TON',url:'https://t.me/buyer/2',seenAt:now};
  const api=async(path,p)=>({results:p.ids===gift.id?[gift]:[]});
  const opts={api,c,orders:[],fee,quotes:[buyer],cfg,rates:{},recentLots:[gift],post:async()=>buyer};
  assert.equal((await crossForCollection(opts))[0].ask.id,gift.id);
  assert.deepEqual(await crossForCollection({...opts,post:async()=>null}),[]);
  assert.deepEqual(await crossForCollection({...opts,api:async()=>({results:[]})}),[]);
  assert.deepEqual(await crossForCollection({...opts,quotes:[]}),[]);
});
test('Для покупателя из чата кнопка ведёт на исходное объявление',()=>{
  const post='https://t.me/buyer/45';
  const lot='https://fragment.com/gift/example-1';
  assert.deepEqual(signalButtons(lot,{buyerUrl:post}),[[
    {text:'Открыть лот',url:lot},{text:'Пост покупателя',url:post},
  ]]);
});
const ask={side:'ask',collection:'Gift Box',number:10,traits:{model:'Green'},source:'Telegram @seller',
  url:'https://t.me/seller/1',price:'900',currency:'RUB',seenAt:now};
const bid={side:'bid',collection:'GiftBox',number:null,traits:{model:['Green','Blue']},source:'Portals',
  url:'https://t.me/demo_bot?start=test',price:'10',saleFee:units('0.02'),currency:'GRAM',seenAt:now};
test('Рубли в сигнале: разные валюты, округление, прямые цены в рублях и отсутствие курса',()=>{
  const rates={RUB:'81.02',USD:'0.50'};
  const mixed=rubleSummary({price:'100',currency:'RUB'},{price:'1',currency:'USD'},'0.000000001','TON',rates,true);
  assert.match(mixed,/покупка 100,00 ₽ · продажа 162,04 ₽/);
  assert.match(mixed,/Остаток до непроверенных расходов · < 0,01 ₽/);
  assert.match(rubleSummary({price:'5.5',currency:'GRAM'},{price:'5.62',currency:'GRAM'},'0.0076','GRAM',rates),/0,62 ₽/);
  const unpriced=rubleSummary({price:'10',currency:'RUB'},{price:'2',currency:'USDT'},'1','USDT',{RUB:'0',USD:'1'});
  assert.match(unpriced,/покупка 10,00 ₽ · продажа нет курса USDT → ₽/);
});
test('Сверяет номер и атрибуты, валюту, комиссии, срок и первичную площадку',()=>{
  const m=compareQuotes(ask,bid,cfg,{RUB:'100'},now);
  assert.equal(m.room,'0.8'); assert.equal(m.knownFees,'0.2');
  for (const change of [{number:11},{traits:{backdrop:'Pink'}},{expiresAt:now-1}])
    assert.equal(compareQuotes(ask,{...bid,...change},cfg,{RUB:'100'},now),null);
  assert.equal(compareQuotes(ask,bid,cfg,{},now),null);
  assert.equal(compareQuotes({...ask,venue:'portals'},bid,cfg,{RUB:'100'},now),null);
  assert.equal(compareQuotes({...ask,price:'980'},bid,cfg,{RUB:'100'},now),null);
  assert.equal(compareQuotes({...ask,source:'Portals',price:'9.7',currency:'TON'},{...bid,source:'Telegram',saleFee:0n},cfg,{},now),null);
});

test('Принимает один нанограмм прибыли и подарок любой цены',async()=>{
  const {data}=await catalog(demoApi);
  const c=data.collections[0];
  const [book]=await offersFor(demoApi,c.id,cfg);
  const offer={...book,bid:units('123456.000000001')};
  const gift={...(await demoApi('nfts/search')).results[0],price:'123456'};
  assert.equal(evaluate(gift,[offer],0n,cfg,now).profit,'0.000000001');
  assert.ok(units(queriesFor([offer],c.id,cfg,0n,0)[0].max_price)>=units(gift.price));
  assert.equal(evaluate({...gift,price:'123456.000000001'},[offer],0n,cfg,now),null);
});

test('Перепроверяет оффер, отличает неподходящий фон Fragment и сверяет точный номер покупателя чата',async()=>{
  const {data,fee}=await catalog(demoApi);
  const c=data.collections[0],orders=await offersFor(demoApi,c.id,cfg);
  const f={...ask,collection:c.name,currency:'GRAM',price:'10',source:'Fragment',traits:{}};
  const p=portalBidQuote(c,orders[0],fee,'demo_bot',now);
  assert.deepEqual(decodeBid(p.url.split('bid_')[1]),[c.id,orders[0].id]);
  const buyer={...bid,collection:c.name,number:42,source:'Telegram @buyer',url:'https://t.me/buyer/1',
    traits:{},price:'30',saleFee:0n};
  const options={api:demoApi,c,orders,fee,quotes:[f,buyer],cfg,botName:'demo_bot',rates:{},post:async()=>buyer};
  const hits=await crossForCollection({...options,details:async q=>({...q,traits:{backdrop:'Wrong'}})});
  assert.ok(!hits.some(m=>m.ask.source==='Fragment'));
  const native=hits.find(m=>m.ask.source==='Portals');
  assert.equal(native.ask.number,42); assert.equal(native.room,'10.65');
  const yes=await crossForCollection({...options,details:async q=>({...q,traits:{backdrop:'Black'}})});
  assert.ok(yes.some(m=>m.ask.source==='Fragment' && m.bid.source==='Portals'));
  const gone=await crossForCollection({...options,api:(path,params)=>path.includes('/all')?{offers:[]}:demoApi(path,params),
    details:async q=>({...q,traits:{backdrop:'Black'}})});
  assert.ok(!gone.some(m=>m.bid.source==='Portals'));
});
