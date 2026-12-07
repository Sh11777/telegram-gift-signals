import {display} from './market.mjs';
import {setTimeout as wait} from 'node:timers/promises';

const center = 'https://toncenter.com/api/v3';
const nftApi = 'https://tonapi.io/v2/nfts';
const market = '0:584ee61b2dff0837116d0fcb5078d93964bcbe9c05fd6a141b1bfca5d6a43e18';
// Both venues use the getgems_sale contract format. Resolve the venue by its address.
const marketapp = '0:9a9cb80adfbd1662f5108766d73355ac2c03304fda1d25a479670e34efcd72b3';
const venues=new Map([[market,'Getgems'],[marketapp,'Marketapp']]);
const address = v => typeof v === 'string' && /^0:[0-9a-f]{64}$/i.test(v) ? v.toLowerCase() : null;
const friendly = v => typeof v === 'string' && /^EQ[A-Za-z0-9_-]{46}$/.test(v);

function giftSale(item) {
  const sale=item?.sale;
  return item?.verified === true && item.trust === 'whitelist' && item.approved_by?.includes('getgems') &&
    address(item.address) && address(item.collection?.address) && address(sale?.address) &&
    venues.has(address(sale.market?.address)) && address(item.owner?.address) === address(sale.address) &&
    sale.price?.currency_type === 'native' && sale.price.decimals === 9 &&
    typeof sale.price.value === 'string' && /^[1-9]\d*$/.test(sale.price.value);
}

export function getgemsQuote(item, contract, book, now) {
  if (!giftSale(item) || contract?.type !== 'getgems_sale' || contract.details?.is_complete !== false ||
      address(contract.address) !== address(item.sale.address) || address(contract.marketplace_address) !== address(item.sale.market.address) ||
      address(contract.nft_address) !== address(item.address) || contract.details.full_price !== item.sale.price.value) return null;
  const nft=contract.nft_item, metadata=item.metadata;
  const title=/^(.+?) #([1-9]\d{0,8})$/.exec(metadata?.name || '');
  if (!title || nft?.init !== true || address(nft.address) !== address(item.address) ||
      address(nft.collection_address) !== address(item.collection.address)) return null;
  const slug=title[1].normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g,'');
  if (!slug || nft.content?.uri !== 'https://nft.fragment.com/gift/'+slug+'-'+title[2]+'.json' ||
      nft.collection?.collection_content?.uri !== 'https://nft.fragment.com/collection/'+slug+'.json') return null;
  const collection=book[nft.collection_address]?.user_friendly, gift=book[nft.address]?.user_friendly;
  if (!friendly(collection) || !friendly(gift)) return null;
  const traits={};
  for (const attr of metadata.attributes || []) {
    if (['Model','Backdrop','Symbol'].includes(attr.trait_type) && typeof attr.value === 'string')
      traits[attr.trait_type.toLowerCase()]=attr.value;
  }
  const platform=venues.get(address(contract.marketplace_address));
  return {side:'ask',source:platform+' (блокчейн TON)',venue:platform.toLowerCase(),feed:'ton-sale',
    id:address(item.address),saleId:address(item.sale.address),collection:title[1],number:Number(title[2]),
    traits,price:display(BigInt(contract.details.full_price)),currency:'TON',seenAt:now,
    url:platform==='Marketapp'?'https://marketapp.org/nft/'+gift+'/':'https://getgems.io/nft/'+collection+'/'+gift};
}

export function getgemsOnchain(request=fetch) {
  let retryAt=0;
  const nextRequest=new Map();
  async function json(url, options={}) {
    if (Date.now()<retryAt) throw Error('пауза после ограничения частоты');
    const host=new URL(url).hostname;
    const slot=Math.max(Date.now(),nextRequest.get(host) || 0);
    nextRequest.set(host,slot+1400);
    if (slot>Date.now()) await wait(slot-Date.now());
    if (Date.now()<retryAt) throw Error('пауза после ограничения частоты');
    const r=await request(url,{...options,redirect:'error',signal:AbortSignal.timeout(9000)});
    if (r.status===429) retryAt=Date.now()+1000*Math.max(90,Number(r.headers.get('Retry-After')) || 0);
    if (!r.ok) throw Error('публичный индекс TON: HTTP '+r.status);
    return r.json();
  }
  async function verified(items) {
    const active=items.filter(i=>giftSale(i) && /^.+? #[1-9]\d{0,8}$/.test(i.metadata?.name??''));
    if (!active.length) return [];
    const params=new URLSearchParams(active.map(i=>['address',i.sale.address]));
    params.set('limit',String(active.length));
    const {nft_sales,address_book}=await json(center+'/nft/sales?'+params);
    if (!Array.isArray(nft_sales) || !address_book) throw Error('Неверный формат контрактов TON');
    const byId=new Map(nft_sales.map(c=>[address(c.address),c]));
    return active.map(i=>getgemsQuote(i,byId.get(address(i.sale.address)),address_book,Date.now())).filter(Boolean);
  }
  const actionsUrl=center+'/actions?action_type=nft_put_on_sale&sort=desc&limit=100';
  async function page({actions,next_cursor},seen) {
      if (!Array.isArray(actions)) throw Error('Неверный формат ленты TON Center');
      const contracts=new Map();
      for (const e of actions) {
        const nft=address(e.details?.nft_item), sale=address(e.details?.sale_address);
        if (e.type==='nft_put_on_sale' && e.success===true && nft && sale && !seen.has(nft)){
          contracts.set(nft,sale);
          seen.add(nft);
        }
      }
      if (!contracts.size) return {rows:[],next_cursor};
      const {nft_items}=await json(nftApi+'/_bulk',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({account_ids:[...contracts.keys()]})});
      if (!Array.isArray(nft_items)) throw Error('Неверный формат карточек TonAPI');
      const rows=await verified(nft_items.filter(i=>contracts.has(address(i.address)) && contracts.get(address(i.address))===address(i.sale?.address)));
      return {rows,next_cursor};
  }
  return {
    async read() {
      const seen=new Set();
      const {rows,next_cursor}=await page(await json(actionsUrl),seen);
      if(typeof next_cursor==='string' && next_cursor.length && next_cursor.length<=2048){
        try{
          const older=await page(await json(actionsUrl+'&cursor='+encodeURIComponent(next_cursor)),seen);
          rows.push(...older.rows);
        }catch(err){
          console.error('TON · вторая страница недоступна: '+err.message);
        }
      }
      return rows;
    },
    async current(quote) {
      const id=address(quote.id);
      if (!id) return null;
      const item=await json(nftApi+'/'+id);
      if (address(item.address)!==id || address(item.sale?.address)!==quote.saleId) return null;
      const [fresh]=await verified([item]);
      return fresh && fresh.venue===quote.venue && fresh.url===quote.url && fresh.number===quote.number && fresh.collection===quote.collection ? fresh : null;
    },
  };
}
