import test from 'node:test';
import assert from 'node:assert/strict';
import {swiftAsk,swiftBid,swiftMarket} from './swift.mjs';
import {telegramListingBook,telegramMarket} from './telegram-market.mjs';
import {liveCandidates} from './external-sources.mjs';
import {demoApi} from './demo.mjs';
import {catalog,offersFor} from './portals.mjs';
import {groupQuote} from './group-reader.mjs';
import {crossForCollection} from './cross-market.mjs';
import {settings} from './market.mjs';
import {readFileSync} from 'node:fs';

const now=Date.now(), name='Test Gift';
test('Сначала проверяется лучшая разница после комиссии, все площадки одной коллекции проверяются вместе',async()=>{
  const cfg=settings(JSON.parse(readFileSync(new URL('./settings.json',import.meta.url))));
  const {data,fee}=await catalog(demoApi),c=data.collections[0],orders=await offersFor(demoApi,c.id,cfg);
  const other={...c,name:'Toy Bear'};
  const queue=liveCandidates();
  queue.remember(c,orders,fee,now);
  queue.remember(other,orders,fee,now);
  const lot=(collection,venue,price,number)=>({side:'ask',source:venue,collection,venue,price,number,
    url:'https://t.me/nft/TestGift-'+number,seenAt:now,expiresAt:now+90000,currency:'TON',traits:{backdrop:'Black'}});
  const rows=[lot(c.name,'telegram','18',1),lot(other.name,'getgems','14',2),lot(other.name,'mrkt','13',3)];
  const next=()=>queue.next(rows,cfg,{},()=>false,now);
  assert.deepEqual(next().quotes,rows.slice(1));
  assert.deepEqual(next().quotes,[rows[0]]);
  assert.equal(next(),undefined);
});
const frame=(market,at=Date.now())=>({type:'event',market,event:'listing',at:new Date(at).toISOString(),
  gift:{title:name,slug:'TestGift',num:5,resellAmountTon:'1000000000'},price:{amount:1000000000,currency:'gram'}});
test('Guest quotes stay separate across venues and never turn cancellations into purchases',()=>{
  const b=telegramListingBook();
  for(const m of ['mrkt','getgems','unknown'])b.update(frame(m,now),now);
  const [a,g]=b.list(now);
  assert.equal(b.list(now).length,2);assert.equal(a.price,'1');assert.equal(g.side,'ask');
  b.update({...frame('mrkt',now),event:'sale'},now);b.update(frame('mrkt',now),now);
  assert.equal(b.current(a,now),null);assert.equal(b.current(g,now),g);
  b.update({...frame('getgems',now+1),event:'price',price:{amount:1,currency:'gram'}},now+1);
  assert.equal(b.current(g,now+1),null);
});
test('Public feed clears on disconnect, rejects obsolete frames and tolerates socket failure',()=>{
  let socket,sub;
  const m=telegramMarket(class {constructor(){socket=this;}send(data){sub=JSON.parse(data);}close(){}});
  m.connect();
  const send=e=>socket.onmessage({data:JSON.stringify(e)});
  send({type:'hello'});assert.deepEqual(sub.markets,['telegram','mrkt','getgems']);
  send({...sub,type:'subscribed'});send(frame('getgems'));assert.equal(m.list().length,1);
  socket.onerror();send(frame('mrkt'));assert.equal(m.list().length,0);
  const broken=telegramMarket(class {constructor(){throw Error('offline');}});
  assert.doesNotThrow(()=>broken.connect());assert.equal(broken.list().length,0);
  m.close();broken.close();
});
test('A live price can trigger an early check, but a cancelled Portals bid or missing Bubble lot never passes',async()=>{
  const cfg=settings(JSON.parse(readFileSync(new URL('./settings.json',import.meta.url))));
  const {data,fee}=await catalog(demoApi),c=data.collections[0],orders=await offersFor(demoApi,c.id,cfg);
  const book=telegramListingBook(),queue=liveCandidates();
  book.update(frame('mrkt',now),now);
  const a={...book.list(now)[0],collection:c.name,traits:{backdrop:'Black'}};
  queue.remember(c,orders,fee,now-600000);
  const next=()=>queue.next([a],cfg,{},()=>false,now);
  assert.equal(next().c,c);assert.equal(next(),undefined);
  const opts={api:demoApi,c,orders,fee,quotes:[a],cfg,rates:{},currentFeed:async q=>q};
  assert.ok((await crossForCollection(opts)).length);
  assert.deepEqual(await crossForCollection({...opts,api:async()=>({offers:[]})}),[]);
  assert.deepEqual(await crossForCollection({...opts,quotes:[{...a,feed:null,source:'Bubble · MRKT'}],currentFeed:async()=>null}),[]);
});
const offer={provider:'getgems',collection:name,scope:{models:['Ruby'],backdrops:['Black'],symbols:[]},
  scope_type:'trait',offer_id:'123',price_ton:15,currency:'TON',quantity:1};
const item={provider:'marketapp',totalPrice:12,link:'https://marketapp.org/nft/abc',normalized:{
  gift:{collection:name,number:8,on_sale:true,attributes:{model:{name:'Ruby'},backdrop:{name:'Black'}}},
  price:{currency:'TON',basis:'live_listing_total'}}};
test('Swift matches exact conditions, prices, ID and current executable status',()=>{
  assert.deepEqual(swiftBid(offer,name).traits,{model:['Ruby'],backdrop:['Black']});
  for (const patch of [{quantity:0},{offer_id:null},{scope:{rarity:['rare']}},{scope_type:'broad'},
    {status:'filled'},{expires_at:Math.floor(now/1000)-5},{currency:'USDT'}]) assert.equal(swiftBid({...offer,...patch},name),null);
  assert.equal(swiftBid({...offer,provider:'mrkt',model:{value:'Multiple'},backdrop:null,symbol:null},name),null);
  assert.ok(swiftBid({...offer,provider:'mrkt',model:{value:'Ruby'},backdrop:null,symbol:null},name));
  assert.equal(swiftAsk(item,name).price,'12');
  for (const patch of [{on_auction:true},{staked:true},{transferable_at:'2999-01-01'},{link:'https://example.org/marketapp'}])
    assert.equal(swiftAsk({...item,...patch},name),null);
});
test('Swift queries live buy orders through its read API',async()=>{
  const swift=swiftMarket('fixture',async(url,opts)=>{
    assert.equal(url,'https://partners.swiftgifts.tg/api/collection_offers');
    assert.equal(opts.headers['X-API-KEY'],'fixture');
    assert.deepEqual(JSON.parse(opts.body).markets,['getgems','mrkt']);
    return Response.json({items:[offer],has_more:true});
  });
  const result=await swift.book(name);
  assert.equal(result.rows.length,1);assert.equal(result.partial,true);
});
test('Scanner rechecks external buyer, handles shared venue links and rejects cancelled or mismatched orders',async()=>{
  const cfg=settings(JSON.parse(readFileSync(new URL('./settings.json',import.meta.url))));
  const a=swiftAsk(item,name),b=swiftBid(offer,name),wrong=swiftBid({...offer,offer_id:'2',scope:{backdrops:['Red']}},name);
  const opts={api:null,c:{name},orders:[],fee:0n,quotes:[a,b,wrong],cfg,rates:{RUB:'100'}};
  const pairs=await crossForCollection({...opts,currentFeed:async q=>q});
  assert.equal(pairs.length,1);assert.equal(pairs[0].bid.id,'123');assert.equal(pairs[0].room,'3');
  assert.equal((await crossForCollection({...opts,currentFeed:async q=>q.side==='bid'?null:q})).length,0);
  assert.equal((await crossForCollection({...opts,rates:{},currentFeed:async q=>q})).length,1);
  assert.equal((await crossForCollection({...opts,cfg:{...cfg,minRub:1n},rates:{},currentFeed:async q=>q})).length,0);
});
test('A notified listing cannot hide a smaller positive spread for another gift on the same order',async()=>{
  const cfg=settings(JSON.parse(readFileSync(new URL('./settings.json',import.meta.url))));
  const a=swiftAsk(item,name), b=swiftBid(offer,name);
  const next={...a,id:'new',url:'https://marketapp.org/nft/def',number:9,price:'14.999999999'};
  const opts={api:null,c:{name},orders:[],fee:0n,quotes:[a,b,next],cfg,rates:{},currentFeed:async q=>q};
  assert.equal((await crossForCollection(opts))[0].ask.number,8);
  for (const quotes of [opts.quotes,[next,b,a]]) {
    const pairs=await crossForCollection({...opts,quotes,seenAsk:q=>q.number===8});
    assert.equal(pairs.length,1);
    assert.equal(pairs[0].ask.number,9);
    assert.equal(pairs[0].room,'0.000000001');
  }
});
test('Telegram native listing uses explicit prices, invalidates on sale, ignores old events and expires',()=>{
  const book=telegramListingBook(),gift={num:8,slug:'TestGift',title:name,resellAmountTon:'12600000000',resellAmountStars:'999',backdrop:'Blue'};
  const frame={type:'event',market:'telegram',event:'listing',gift,at:new Date(now-300).toISOString(),price:{amount:999,currency:'xtr'}};
  book.update(frame,now);const [row]=book.list(now);
  assert.equal(row.price,'12.6');assert.equal(row.currency,'GRAM');assert.equal(row.traits.backdrop,'Blue');
  book.update({...frame,at:new Date(now-100).toISOString(),event:'delisting'},now);
  book.update(frame,now);assert.equal(book.current(row,now),null);
  book.update({...frame,price:{amount:998,currency:'xtr'},at:new Date(now).toISOString()},now);assert.deepEqual(book.list(now),[]);
  book.update({...frame,gift:{...gift,resellAmountTon:'0'},at:new Date(now+5).toISOString()},now+5);
  assert.equal(book.list(now+5)[0].currency,'XTR');assert.deepEqual(book.list(now+100000),[]);
});
test('Imports only explicit, priced offers from configured Telegram groups',()=>{
  const post={group:'giftsellss',id:19,text:'Куплю любой Test Gift за 11 TON',at:now};
  assert.equal(groupQuote(post).side,'bid');assert.equal(groupQuote(post).url,'https://t.me/giftsellss/19');
  assert.equal(groupQuote({...post,group:'othergroup'}),null);
  assert.equal(groupQuote({...post,text:'Куплю подарки, пишите в личку'}),null);
});
