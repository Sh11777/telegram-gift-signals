import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {activeOffers, baseFee, collectionsForScan, display, evaluate, queriesFor, settings, units} from './market.mjs';
import {catalog, feeFor, inspect, portals, recheck, offersFor} from './portals.mjs';
import {demoApi} from './demo.mjs';

const cfg = settings({...JSON.parse(readFileSync(new URL('./settings.json',import.meta.url))),minProfitRub:'0'});
const sampleCfg = {...cfg,cap:units('25'),min:units('0.5'),extra:0n,roi:units('2'),minOfferSeconds:20};
const {data, fee} = await catalog(demoApi);
const c = data.collections[0];
const dataPath = 'collection-offers/' + c.id + '/all';
test('Portals honours a depleted window and 429 Retry-After for all queued calls',async()=>{
  let time=0;
  const calls=[];
  const api=portals('fixture',async()=>{
    calls.push(time);
    if(calls.length===1)return Response.json({},{headers:{'X-RateLimit-Remaining':'0','X-RateLimit-Reset':'2'}});
    if(calls.length===2)return new Response('',{status:429,headers:{'Retry-After':'4'}});
    return Response.json({});
  },1100,async ms=>{time+=ms;},()=>time);
  await Promise.all([api('market/config'),api('nfts/search'),api('collection-offers/collections')]);
  assert.equal(calls.length,4);
  assert.ok(calls[1]>=2000 && calls[2]-calls[1]>=4000 && calls[3]-calls[2]>1100);
});
const original = (await demoApi(dataPath))[0].offers;
const [gift, otherColor, locked] = (await demoApi('nfts/search')).results;
const now = Date.now();
const eligible = rows => activeOffers([{offers:rows}],c.id,now,20);
test('Новый лот за пределами обычной выдачи даёт сигнал только при живой паре',async()=>{
  let active=true, available=true;
  const api=async(path,params)=>{
    if(path===dataPath)return [{offers:active?original:[]}];
    assert.equal(path,'nfts/search');
    if(params.ids)return {results:available?[gift]:[]};
    if(params.sort_by!=='listed_at desc')return {results:[]};
    assert.equal(params.max_price,undefined);
    return {results:[gift,otherColor]};
  };
  const run=()=>inspect(api,c,sampleCfg,fee,0);
  assert.equal((await run()).signal.giftId,gift.id);
  available=false;
  assert.equal((await run()).signal,null);
  active=false;available=true;
  assert.equal((await run()).signal,null);
});
test('Full Portals page: collect general bids, keep rotating traits, recheck and drop closed bids',async()=>{
  const id='00000000-0000-4000-8000-000000666666';
  const rows=Array.from({length:100},(_,i)=>({...original[0],collection_id:id,
    id:'00000000-0000-4000-8000-'+String(i+100).padStart(12,'0'),scope:{models:['Model '+i]}}));
  const general={...original[1],collection_id:id,scope:{}};
  const calls=[];
  const api=async(path,q)=>{
    calls.push(q.scope||'mixed');
    return [{offers:q.scope==='broad'?[general,general]:rows}];
  };
  const bids=await offersFor(api,id,cfg);
  assert.equal(bids.length,101);
  assert.deepEqual(calls,['mixed','broad']);
  const queries=i=>queriesFor(bids,id,{...cfg,scopeSearchesPerCollection:3},fee,i);
  assert.equal(queries(0)[0].filter_by_models,undefined);
  assert.notDeepEqual(queries(0)[1],queries(1)[1]);
  general.current_nfts=general.max_nfts;
  assert.equal((await offersFor(api,id,cfg)).length,100);
  assert.deepEqual(calls.slice(2),['broad','trait']);
});
const quote = (g, overrides = {}) => evaluate(g,eligible(original),fee,{...sampleCfg,...overrides},now);

test('Обход всего каталога при нулевых объёмах, обновлениях и ручном выборе', () => {
  const rows = Array.from({length:7}, (_,i) => ({
    id:'00000000-0000-4000-8000-' + String(i).padStart(12,'0'),
    name:'Gift ' + i,
    day_volume:0
  }));
  const visits = new Map();
  const batch = (list, round) => {
    const picked = collectionsForScan({collections:list}, {...sampleCfg,autoCollectionCount:3}, visits);
    for (const row of picked) visits.set(row.id,{round});
    return picked.map(row => row.name);
  };
  assert.deepEqual(batch(rows,0),['Gift 0','Gift 1','Gift 2']);
  assert.deepEqual(batch([...rows].reverse(),1),['Gift 6','Gift 5','Gift 4']);
  assert.deepEqual(batch(rows,2),['Gift 3','Gift 0','Gift 1']);
  assert.equal(visits.size,7);
  const updated = rows.map(row => ({...row,day_volume:row.name==='Gift 5' ? 100 : 0}));
  assert.deepEqual(batch(updated,3),['Gift 2','Gift 5','Gift 4']);
  const pinned = collectionsForScan({collections:updated},{...sampleCfg,collections:['Gift 0','Gift 4']},visits);
  assert.deepEqual(pinned.map(row=>row.name),['Gift 0','Gift 4']);
});

test('Точный чистый результат, комиссия и запасная заявка', () => {
  const q = quote(gift);
  assert.equal(q.profit,'0.6');
  assert.equal(q.fee,'0.4');
  assert.equal(q.backupProfit,'-1.36');
  assert.equal(quote(gift,{extra:units('0.11')}),null);
  assert.equal(quote(gift,{roi:units('4')}),null);
  assert.equal(quote(gift,{cap:units('18.99')}),null);
  assert.equal(display(units('1.000000001')-units('1')),'0.000000001');
  assert.equal(feeFor({zero_commission:true},fee),0n);
  assert.throws(() => baseFee({commission:'2'}));
});
test('Исключаются неверные свойства, другие экземпляры, свои лоты и будущие блокировки', () => {
  for (const g of [otherColor,locked,{...gift,is_owned:true},{...gift,status:'unlisted'},
    {...gift,unlocks_at:'invalid'},{...gift,collection_id:original[0].id}]) assert.equal(quote(g),null);
  const withScope = scope => eligible([{...original[0],scope}]);
  const q = scope => evaluate(gift,withScope(scope),fee,sampleCfg,now);
  assert.ok(q({models:['Other','Classic'],backdrops:['Black'],symbols:['Star']}));
  assert.equal(q({models:['Other'],backdrops:['Black']}),null);
  assert.ok(q({models:[],backdrops:[],symbols:[]}));
  assert.equal(q({serials:[42]}),null);
  assert.equal(q(null),null);
});
test('Остаток, срок, владелец, срок жизни заявки и отказ при изменении структуры', () => {
  for (const change of [{sender_id:123},{current_nfts:1},{current_nfts:-1},{status:'canceled'},
    {expires_at:new Date(now+1000).toISOString()},{expires_at:'invalid'}]) {
    assert.equal(eligible([{...original[0],...change}]).length,0);
  }
  assert.throws(() => activeOffers({opaque:[]},c.id,now,20));
  assert.throws(() => collectionsForScan(data,{...sampleCfg,collections:['отсутствует']}));
  assert.equal(queriesFor(eligible(original),c.id,sampleCfg,fee,0)[0].max_price,'19.1');
});
test('Повторная проверка отсекает исчезновение заявки и подмену лота', async () => {
  const result = await inspect(demoApi,c,sampleCfg,fee,0);
  assert.equal(result.signal.profit,'0.6');
  const canceled = (path,params) => path === dataPath ? [{offers:original.slice(1)}] : demoApi(path,params);
  assert.equal(await recheck(canceled,result.signal,sampleCfg,fee),null);
  const wrongGift = (path,params) => path === 'nfts/search' ? {results:[otherColor]} : demoApi(path,params);
  assert.equal(await recheck(wrongGift,result.signal,sampleCfg,fee),null);
  assert.equal((await inspect(demoApi,c,sampleCfg,fee,0,() => true)).signal,null);
});
test('Portals получает только GET, отдельный заголовок и правильные фильтры', async () => {
  let url, options;
  const api = portals('example-token',async (u,o) => { url=u; options=o; return Response.json({results:[]}); },0);
  await api('nfts/search',{status:'listed',filter_by_models:['A','B']});
  assert.equal(url.origin,'https://portal-market.com');
  assert.equal(url.pathname,'/partners/nfts/search');
  assert.deepEqual(url.searchParams.getAll('filter_by_models'),['A','B']);
  assert.equal(options.method,'GET');
  assert.equal(options.headers.Authorization,'partners example-token');
  const bad = portals('example-token',async () => Response.json({code:'PARTNER_INVALID_KEY'},{status:401}),0);
  await assert.rejects(bad('market/config'), e => e.fatal && !e.message.includes('example-token'));
});
