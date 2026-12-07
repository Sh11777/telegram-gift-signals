const venues = {mrkt:'MRKT', getgems:'Getgems', marketapp:'Marketapp'};
const fields = {models:'model', backdrops:'backdrop', symbols:'symbol'};
const slug = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g,'');
const decimal = value => /^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/.test(String(value)) && Number(value)>0 ? String(value) : null;
function timestamp(value) {
  if (value == null) return null;
  if (/^\d{10}(?:\d{3})?$/.test(String(value))) return Number(value)*(String(value).length===10?1000:1);
  return typeof value==='string' ? Date.parse(value) : NaN;
}
function traitsForBid(row) {
  const traits={};
  if (row.provider === 'getgems') {
    if (!row.scope || !['broad','trait'].includes(row.scope_type) ||
        Object.keys(row.scope).some(k=>!Object.hasOwn(fields,k))) return null;
    for (const [plural,key] of Object.entries(fields)) {
      const list=row.scope[plural] ?? [];
      if (!Array.isArray(list) || !list.every(v=>typeof v==='string' && v.trim())) return null;
      if (list.length) traits[key]=list;
    }
    if ((row.scope_type==='trait') !== Boolean(Object.keys(traits).length)) return null;
  } else {
    for (const key of Object.values(fields)) {
      const attr=row[key];
      if (attr === undefined) return null;
      if (attr===null || attr.value==='All') continue;
      if (typeof attr.value!=='string' || !attr.value.trim() || attr.value==='Multiple') return null;
      traits[key]=attr.value;
    }
  }
  return traits;
}
function linkFor(venue,raw) {
  try {
    const url=new URL(raw);
    if (url.protocol!=='https:' || url.username || url.password || url.port) return null;
    if (venue==='getgems' && url.hostname==='getgems.io' && url.pathname!=='/') return url.href;
    if (venue==='marketapp' && ['marketapp.org','marketapp.ws'].includes(url.hostname) && url.pathname!=='/') return url.href;
    if (venue==='mrkt' && ['mrkt.xyz','www.mrkt.land'].includes(url.hostname) && url.pathname!=='/') return url.href;
    if (url.hostname==='t.me' && url.searchParams.has('startapp') &&
        url.pathname.split('/')[1].toLowerCase()===({mrkt:'mrkt',getgems:'getgemsnftbot',marketapp:'marketapp'})[venue]) return url.href;
  } catch {}
  return null;
}
export function swiftBid(row,name,now=Date.now()) {
  if (!row || !['mrkt','getgems'].includes(row.provider) || slug(row.collection)!==slug(name) ||
      !/^(ton|gram)$/i.test(row.currency) || !decimal(row.price_ton) ||
      (row.quantity!=null && (!Number.isSafeInteger(row.quantity) || row.quantity<1)) ||
      (row.status!=null && !/^(active|open|available)$/i.test(row.status)) ||
      !(typeof row.offer_id==='string' || Number.isSafeInteger(row.offer_id)) || !String(row.offer_id).trim() ||
      (row.number!=null && !(Number.isSafeInteger(row.number) && row.number>0)) ||
      (row.gift_id!=null && row.number==null)) return null;
  const expiresAt=timestamp(row.expires_at), traits=traitsForBid(row);
  if (!traits || (expiresAt!==null && !(expiresAt>now))) return null;
  const direct=linkFor(row.provider,row.offer_url);
  const collectionUrl=row.provider==='getgems' && /^([EU]Q[\w-]{46}|0:[a-f\d]{64})$/i.test(row.collection_address ?? '')
    ? 'https://getgems.io/collection/'+row.collection_address : null;
  return {side:'bid',source:venues[row.provider],venue:row.provider,feed:'swift',id:String(row.offer_id),
    collection:name,number:row.number ?? null,traits,price:String(row.price_ton),currency:'GRAM',seenAt:now,expiresAt,
    url:direct || collectionUrl || (row.provider==='mrkt'?'https://t.me/mrkt':'https://getgems.io/gifts-collection'),
    button:direct?'Открыть заявку':collectionUrl?'Коллекция в Getgems':'Открыть '+venues[row.provider]};
}
export function swiftAsk(row,name,now=Date.now()) {
  if (!row || !Object.hasOwn(venues,row.provider)) return null;
  const norm=row.normalized, gift=norm?.gift, price=norm?.price;
  if (!gift || slug(gift.collection)!==slug(name) || !Number.isSafeInteger(gift.number) || gift.number<1 ||
      price?.basis!=='live_listing_total' || !/^(ton|gram)$/i.test(price.currency) ||
      !decimal(row.totalPrice) || gift.on_sale===false || row.on_sale===false || gift.premarket || row.premarket ||
      row.staked || row.lucky_buy || row.on_auction ||
      [row.transferable_at,row.resale_available_at,row.export_available_at].some(x=>x!=null && !(timestamp(x)<=now))) return null;
  let url=linkFor(row.provider,row.link) || linkFor(row.provider,row.webapp_url);
  if (!url && row.provider==='getgems' && /^[EU]Q[\w-]{46}$/.test(row.nft_address ?? '') &&
      /^[EU]Q[\w-]{46}$/.test(row.collection_id ?? '')) url='https://getgems.io/nft/'+row.collection_id+'/'+row.nft_address;
  if (!url && /^https:\/\/t\.me\/swiftgifts_official_bot(?:\/\w+)?\?startapp=[\w-]+$/i.test(gift.webapp_url ?? '')) url=gift.webapp_url;
  if (!url) return null;
  const traits={};
  for (const key of Object.values(fields)) if (typeof gift.attributes?.[key]?.name==='string') traits[key]=gift.attributes[key].name;
  return {side:'ask',source:venues[row.provider],venue:row.provider,feed:'swift',collection:name,number:gift.number,
    traits,price:String(row.totalPrice),currency:'GRAM',seenAt:now,url};
}

export function swiftMarket(key,request=fetch) {
  let retryAt=0, next=0;
  async function query(route,body) {
    if (retryAt>Date.now()) throw Error('пауза после ответа Swift');
    const start=Math.max(next,Date.now());
    next=start+1050;
    if (start>Date.now()) await new Promise(resolve=>setTimeout(resolve,start-Date.now()));
    if (retryAt>Date.now()) throw Error('пауза после ответа Swift');
    const response=await request('https://partners.swiftgifts.tg'+route,{method:'POST',redirect:'error',
      headers:{'X-API-KEY':key,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
    if (!response.ok) {
      if ([401,402,403,429].includes(response.status)) retryAt=Date.now()+1000*(response.status===429 ?
        Math.max(1,Number(response.headers.get('retry-after'))||30) : 300);
      throw Error('Swift HTTP '+response.status);
    }
    const data=await response.json();
    if (!Array.isArray(data.items)) throw Error('Swift вернул неизвестный формат');
    return data;
  }
  async function book(name) {
    const data=await query('/api/collection_offers',{collection:name,markets:['getgems','mrkt'],order:'high',limit:25});
    return {rows:data.items.map(row=>swiftBid(row,name)).filter(Boolean),
      partial:!!(data.has_more || data.meta?.partial || data.coverage_complete===false)};
  }
  async function lots(name,number) {
    const data=await query('/api/aggregator?page=0&limit=25',{name,market:['mrkt','getgems','marketapp'],
      sort_by:'price asc',...(number?{number}:{} )});
    return data.items.map(row=>swiftAsk(row,name)).filter(Boolean);
  }
  return {book,lots};
}
