import test from 'node:test';
import assert from 'node:assert/strict';
import {getgemsOnchain,getgemsQuote} from './getgems-onchain.mjs';

const itemId='0:'+'a'.repeat(64), saleId='0:'+'b'.repeat(64), collectionId='0:'+'c'.repeat(64);
const marketplace='0:584ee61b2dff0837116d0fcb5078d93964bcbe9c05fd6a141b1bfca5d6a43e18';
const ma='0:9a9cb80adfbd1662f5108766d73355ac2c03304fda1d25a479670e34efcd72b3';
const item={
  address:itemId,verified:true,approved_by:['getgems'],trust:'whitelist',owner:{address:saleId},
  collection:{address:collectionId},metadata:{name:'Toy Bear #17',attributes:[{trait_type:'Model',value:'Ruby'}]},
  sale:{address:saleId,market:{address:marketplace},price:{value:'1250000000',decimals:9,currency_type:'native'}},
};
const contract={
  type:'getgems_sale',address:saleId,marketplace_address:marketplace,nft_address:itemId,
  details:{is_complete:false,full_price:'1250000000'},
  nft_item:{init:true,address:itemId,collection_address:collectionId,
    content:{uri:'https://nft.fragment.com/gift/toybear-17.json'},
    collection:{collection_content:{uri:'https://nft.fragment.com/collection/toybear.json'}}},
};
const book={
  [itemId]:{user_friendly:'EQ'+'A'.repeat(46)},
  [collectionId]:{user_friendly:'EQ'+'B'.repeat(46)},
};

test('Marketapp needs two matching marketplace addresses and uses its own NFT link',()=>{
  const m={...item,sale:{...item.sale,market:{address:ma}}};
  const sale={...contract,marketplace_address:ma};
  const q=getgemsQuote(m,sale,book,100);
  assert.equal(q.venue,'marketapp');
  assert.equal(q.feed,'ton-sale');
  assert.equal(q.url,'https://marketapp.org/nft/'+book[itemId].user_friendly+'/');
  assert.equal(getgemsQuote(m,contract,book,100),null);
  assert.equal(getgemsQuote(item,sale,book,100),null);
  assert.equal(getgemsQuote(m,{...sale,details:{...sale.details,is_complete:true}},book,100),null);
  assert.equal(getgemsQuote({...m,metadata:{name:'example.ton'}},sale,book,100),null);
});

test('Getgems accepts only a matching, open native TON sale of the original Telegram gift',()=>{
  const quote=(i=item,c=contract,b=book)=>getgemsQuote(i,c,b,1000);
  const q=quote();
  assert.equal(q.collection,'Toy Bear');assert.equal(q.number,17);assert.equal(q.price,'1.25');
  assert.equal(q.traits.model,'Ruby');assert.equal(q.side,'ask');assert.equal(q.seenAt,1000);
  assert.equal(q.url,'https://getgems.io/nft/'+book[collectionId].user_friendly+'/'+book[itemId].user_friendly);
  for (const change of [{verified:false},{approved_by:[]},{trust:'none'},{owner:{address:collectionId}},
    {sale:{...item.sale,price:{...item.sale.price,currency_type:'jetton'}}},
    {metadata:{name:'Toy Bear #18'}}]) assert.equal(quote({...item,...change}),null);
  for (const change of [{type:'auction'},{nft_address:collectionId},{address:collectionId},{marketplace_address:saleId},
    {details:{...contract.details,is_complete:true}},{details:{...contract.details,full_price:'1'}},
    {nft_item:{...contract.nft_item,content:{uri:'https://example.org/toybear-17.json'}}}])
    assert.equal(quote(item,{...contract,...change}),null);
  assert.equal(quote(item,contract,{}),null);
});

test('Getgems reader deduplicates placements, ignores stale sale IDs and rechecks the quoted sale',async()=>{
  let liveItem=structuredClone(item),bulkCalls=0,contractCalls=0;
  const event={type:'nft_put_on_sale',success:true,details:{nft_item:itemId,sale_address:saleId}};
  const reader=getgemsOnchain(async(url,options)=>{
    const u=new URL(url);
    if (u.pathname.endsWith('/actions')) {
      assert.equal(u.searchParams.get('action_type'),'nft_put_on_sale');assert.equal(u.searchParams.get('limit'),'100');
      return Response.json({actions:[{...event,success:false},event,{...event,details:{...event.details,sale_address:collectionId}}]});
    }
    if (u.pathname.endsWith('/_bulk')) {
      bulkCalls++;assert.equal(options.method,'POST');assert.deepEqual(JSON.parse(options.body),{account_ids:[itemId]});
      return Response.json({nft_items:[item,{...item,address:collectionId}]});
    }
    if (u.pathname.endsWith('/nft/sales')) {
      contractCalls++;assert.deepEqual(u.searchParams.getAll('address'),[saleId]);
      return Response.json({nft_sales:[contract],address_book:book});
    }
    assert.equal(u.pathname,'/v2/nfts/'+itemId);
    return Response.json(liveItem);
  });
  const [q,...rest]=await reader.read();
  assert.equal(rest.length,0);assert.equal(q.saleId,saleId);assert.equal(bulkCalls,1);
  assert.equal((await reader.current(q)).price,'1.25');
  liveItem.sale=null;
  assert.equal(await reader.current(q),null);assert.equal(contractCalls,2);
});

test('A provider rate limit pauses subsequent requests',async()=>{
  let calls=0;
  const reader=getgemsOnchain(async()=>{calls++;return new Response('',{status:429,headers:{'retry-after':'90'}});});
  await assert.rejects(reader.read(),/429/);await assert.rejects(reader.read(),/пауза/);assert.equal(calls,1);
});

test('Getgems follows the TON cursor, confirms the older sale and ignores duplicates',async()=>{
  const event={type:'nft_put_on_sale',success:true,details:{nft_item:itemId,sale_address:saleId}};
  let pages=0;
  const reader=getgemsOnchain(async url=>{
    const u=new URL(url);
    if(u.pathname.endsWith('/actions')){
      pages++;
      if(pages===1)return Response.json({actions:[],next_cursor:'cursor+/='});
      assert.equal(u.searchParams.get('cursor'),'cursor+/=');
      return Response.json({actions:[event,event],next_cursor:'more'});
    }
    if(u.pathname.endsWith('/_bulk'))return Response.json({nft_items:[item]});
    return Response.json({nft_sales:[contract],address_book:book});
  });
  const rows=await reader.read();
  assert.equal(pages,2);assert.equal(rows.length,1);assert.equal(rows[0].id,itemId);
});
