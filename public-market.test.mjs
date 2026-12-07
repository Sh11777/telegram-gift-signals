import assert from 'node:assert/strict';
import test from 'node:test';
import {readMarketQuotes,readFragmentCollection,readFragmentGift,readBubbleCollection} from './public-market.mjs';

test('Fragment recovers once from a server error, respects cooldown and never retries access denials',async()=>{
  let calls=0;
  const request=async()=>++calls===1?new Response('',{status:500}):new Response('<div class="tm-no-found"></div>');
  assert.deepEqual(await readFragmentCollection('Bear',request),[]);
  assert.equal(calls,2);
  let blocked=0;
  const limit=async()=>{blocked++;return new Response('',{status:429,headers:{'Retry-After':'60'}});};
  await assert.rejects(readFragmentCollection('Bear',limit),/429/);
  await assert.rejects(readFragmentCollection('Frog',limit),/пауза/);
  assert.equal(blocked,1);
  await assert.rejects(readFragmentCollection('Bear',async()=>{blocked++;return new Response('',{status:403});}),/403/);
  assert.equal(blocked,2);
});

const card = (slug, serial, price, status) => `<a href="/gift/${slug}?filter=sale" class="tm-grid-item">
  <span class="item-name">Jester&#39;s Hat</span><span class="item-num">&nbsp;#${serial}</span>
  <div class="tm-grid-item-value tm-value icon-before icon-ton">${price}</div>
  <div class="tm-grid-item-status tm-status-avail">${status}</div></a>`;

test('Fragment reads current fixed-price listings, excludes auctions and deduplicates sort orders', async () => {
  const buffer = '<div class="tm-catalog-grid">' + card('jesterhat-70',70,'1,201.25','For sale') +
    card('jesterhat-71',71,'5','On auction') + card('jesterhat-72',72,'7','Sold') +
    card('jesterhat-73',99,'9','For sale') + '</div>';
  const request = async (url,options) => {
    assert.equal(new URL(url).origin,'https://fragment.com');
    assert.equal(options.method,'GET');
    assert.equal(options.headers.Authorization,undefined);
    return new Response(buffer);
  };
  const [quote,...rest] = await readMarketQuotes(request);
  assert.equal(rest.length,0);
  assert.equal(quote.side,'ask');
  assert.equal(quote.collection,"Jester's Hat");
  assert.equal(quote.price,'1201.25');
  assert.equal(quote.url,'https://fragment.com/gift/jesterhat-70');
  await assert.rejects(readMarketQuotes(async () => new Response('Verification page')),/Fragment/);
});

test('Fragment rechecks the exact card, current buy-now price and attributes; ignores history', async () => {
  const quote = {source:'Fragment',side:'ask',collection:'Pet Snake',number:25,url:'https://fragment.com/gift/petsnake-25',price:'12'};
  const mock = (status, title, enabled=true) => async () => new Response(`
    <span class="tm-section-header-title">${title}</span>
    <span class="tm-section-header-status tm-status-avail">${status}</span>
    <tr><td><div class="table-cell">Model</div></td><td><a href="/gifts/petsnake" class="table-cell-value-link">Red &amp; Blue</a></td></tr>
    ${enabled ? '<button class="btn js-buy-now-btn" data-bid-amount="11.25">Buy</button>' : ''}
    <div>Ownership History</div><div class="table-cell-value tm-value icon-before icon-ton">200</div>`);
  const detail = await readFragmentGift(quote,mock('For sale','Pet Snake #25'));
  assert.equal(detail.price,'11.25');
  assert.deepEqual(detail.traits,{model:'Red & Blue'});
  assert.equal(await readFragmentGift(quote,mock('On auction','Pet Snake #25')),null);
  assert.equal(await readFragmentGift(quote,mock('For sale','Pet Snake #26')),null);
  assert.equal(await readFragmentGift(quote,mock('For sale','Pet Snake #25',false)),null);
  assert.equal(await readFragmentGift({...quote,url:'https://elsewhere.test/gift/petsnake-25'},()=>assert.fail()),null);
});

test('Fragment reads the requested collection without mixing in neighbouring or unknown collections', async () => {
  const page = '<div class="tm-catalog-grid">' + card('jesterhat-70',70,'9','For sale') +
    card('petsnake-2',2,'1','For sale').replace('Jester&#39;s Hat','Pet Snake') + '</div>';
  const quotes = await readFragmentCollection("Jester’s Hat",async (address, options) => {
    assert.equal(address,'https://fragment.com/gifts/jestershat?filter=sale&sort=price_asc');
    assert.equal(options.method,'GET');
    return new Response(page);
  });
  assert.deepEqual(quotes.map(q=>q.number),[70]);
  assert.deepEqual(await readFragmentCollection('Missing',async()=>new Response(null,{status:404})),[]);
});

test('Bubble retains the upstream timestamp, originating market and exact listing, skipping floors and sales', async () => {
  const row = `<tr><td data-l="Number"><span>#70</span></td><td data-l="Model">Gala</td>
    <td data-l="Backdrop"><span><span class="swatch"></span><span>Light Blue</span></span></td>
    <td data-l="Symbol">—</td><td data-l="Price, GRAM">12.01</td><td data-l="Marketplace">MRKT</td>
    <td data-l=""><a href="https://t.me/bubbl/app?startapp=gift-8409" rel="noopener">Buy</a></td></tr>`;
  const html = `<h1>Myth Mask: price and floor today</h1><h2 id="cheapest">Cheapest listings</h2>
    <table>${row}${row.replace('t.me/bubbl/','other.test/bubbl/')}</table>
    <h2>Recent sales</h2><table>${row}</table><p>Last update: 2026-01-03 14:29 UTC.</p>`;
  const quotes = await readBubbleCollection('Myth Mask',async()=>new Response(html));
  for(const [label,venue] of [['Gates Market','gates'],['Marketapp','marketapp'],['Pixel Market','pixel'],['Disintar','disintar'],['Major','major']]){
    const rows=await readBubbleCollection('Myth Mask',async()=>new Response(html.replaceAll('MRKT',label)));
    assert.equal(rows.length,1);
    assert.equal(rows[0].venue,venue);
    assert.equal(rows[0].side,'ask');
  }
  assert.deepEqual(quotes,[{side:'ask',source:'Bubble · MRKT',venue:'mrkt',collection:'Myth Mask',
    number:70,traits:{model:'Gala',backdrop:'Light Blue'},price:'12.01',currency:'GRAM',
    url:'https://t.me/bubbl/app?startapp=gift-8409',seenAt:Date.UTC(2026,0,3,14,29)}]);
  await assert.rejects(readBubbleCollection('Myth Mask',async()=>new Response(html.replace('Last update','Missing'))),/Bubble/);
});
