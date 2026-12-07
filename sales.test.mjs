import test from 'node:test';
import assert from 'node:assert/strict';
import {demoApi} from './demo.mjs';
import {catalog,inspect} from './portals.mjs';
import {settings} from './market.mjs';
import {readFileSync} from 'node:fs';
import {saleBoard,saleRows,latestSales} from './sales.mjs';

const cfg=settings(JSON.parse(readFileSync(new URL('./settings.json',import.meta.url))));
const {data,fee}=await catalog(demoApi),c=data.collections[0];
const gifts=(await demoApi('nfts/search')).results;

test('No buyer required for recent and cheapest listings, including collections absent from buy orders',async()=>{
  const calls=[];
  const api=async(path,query)=>{
    if(path.endsWith('/all'))return {offers:[]};
    calls.push(query);return demoApi(path,query);
  };
  const latest=await latestSales(api,cfg);
  assert.equal(latest.length,2);
  const r=await inspect(api,c,cfg,fee,0);
  assert.equal(r.signal,null);
  assert.equal(saleRows(r.listings,c).length,2);
  assert.deepEqual(calls.map(q=>q.sort_by),['listed_at desc','price asc']);
  assert.equal(calls[0].collection_id,undefined);
  assert.ok(calls.every(q=>!('max_price' in q) && q.status==='listed' && q.is_owned==='false'));
});
test('Locked, reserved, owned, bundled and malformed gifts are excluded',()=>{
  for(const patch of [{bundle_id:'x'},{fiat_purchase_in_progress:true},{status:'sold'},{is_owned:true},
    {price:'0'},{price:'bad'},{external_collection_number:0},{unlocks_at:'2999-01-01'}]){
    assert.deepEqual(saleRows([{...gifts[0],...patch}]),[]);
  }
});
test('Only distinct current asks for one collection count and pause clears the board',()=>{
  const b=saleBoard(),[a,z]=saleRows(gifts,c);
  b.save(c.name,[a,z,{...a,number:77,side:'bid',price:'1'},{...a,number:78,collection:'Other',price:'1'},
    {...a,price:'0.1',seenAt:a.seenAt-1},{...a,number:80,feed:'see',price:'1'}]);
  const res=b.view();
  assert.match(res.text,/Разница 1 GRAM/);
  assert.equal(res.buttons.length,2);assert.equal(res.buttons[0][0].url,z.url);
  assert.equal(b.view({},a.seenAt+301000).buttons,undefined);
  b.update([a]);b.save(c.name,[a,{...z,price:a.price}]);
  assert.match(b.view().text,/Разница 0 GRAM/);
  b.clear();assert.equal(b.view().buttons,undefined);
});
