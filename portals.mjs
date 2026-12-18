import {activeOffers, baseFee, evaluate, queriesFor, units, meetsRubleFloor} from './market.mjs';
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export const collectionLink = id => 'https://t.me/portals/market?startapp=collection-'+id;
export function portals(key, request = fetch, gap = 1100, wait=sleep, clock=Date.now) {
  if (!key) throw Error('Ключ Portals не настроен. Выполни start.cmd setup.');
  const headers = {Authorization: 'partners ' + key};
  let tail = Promise.resolve();
  let next = 0,penalty=0;
  async function send(path, params = {}, body, allowed = () => true) {
    const reading = body === undefined;
    const url = new URL('https://portal-market.com/partners/' + path);
    for (const [k,v] of Object.entries(params)) {
      for (const item of [].concat(v)) url.searchParams.append(k,item);
    }
    const attempts = reading ? 3 : 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const delay=next-clock();
      if(delay>30000)throw Object.assign(Error('Portals · пауза до сброса лимита запросов.'),{unsent:true});
      await wait(Math.max(0,delay));
      if (!allowed()) throw Object.assign(Error('Portals · проверка остановлена или устарела.'),{unsent:true,paused:true});
      next = clock() + gap + penalty;
      let res;
      const options = reading ? {method:'GET',headers} :
        {method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)};
      try { res = await request(url,{...options,redirect:'error',signal:AbortSignal.timeout(12000)}); }
      catch { if (attempt + 1 < attempts) { next += 1000 * (attempt+1); continue; } throw Error('Portals: сеть или тайм-аут.'); }
      const reset=Number(res.headers.get('X-RateLimit-Reset'));
      if(res.headers.get('X-RateLimit-Remaining')==='0' && Number.isFinite(reset) && reset>0)
        next=Math.max(next,clock()+Math.ceil(reset*1000)+80);
      if (res.ok) {
        penalty=Math.max(0,penalty-50);
        return res.status === 204 ? null : res.json();
      }
      if (res.status === 401 || res.status === 403) {
        const code = (await res.json().catch(() => ({}))).code;
        throw Object.assign(Error('Portals: доступ отклонён (' + res.status + (typeof code === 'string' ? ' ' + code : '') +
          '). Проверь ключ, тариф и доступ в Partner API.'), {fatal:true,status:res.status});
      }
      if (res.status === 429 || res.status >= 500) {
        const hint=res.headers.get('Retry-After');
        const seconds=Number.isFinite(Number(hint))?Number(hint):(Date.parse(hint)-clock())/1000;
        if(res.status===429)penalty=Math.min(3000,penalty+400);
        next=Math.max(next,clock()+Math.ceil(1000*Math.max(2**(attempt+1),
          Number.isFinite(seconds)?seconds:0,Number.isFinite(reset)?reset:0))+100);
        if (attempt + 1 < attempts) continue;
      }
      throw Object.assign(Error('Portals HTTP ' + res.status + ' · ' + path),{status:res.status});
    }
  }
  const enqueue = (path, params, body, allowed) => {
    const job = tail.then(() => send(path, params, body, allowed));
    tail = job.catch(() => {});
    return job;
  };
  const get = (path, params) => enqueue(path,params);
  get.post = (path, body, allowed) => enqueue(path,{},body,allowed);
  return get;
}
// A full mixed page can contain nothing but rare traits. Remember only the
// pagination strategy, never a price or a live order, between checks.
const splitBooks = new Set();
export async function offersFor(api, collection, cfg) {
  const path='collection-offers/'+collection+'/all';
  const read=async scope=>{
    const raw=await api(path,{limit:'100',...(scope?{scope}:{})});
    const groups=Array.isArray(raw)?raw:[raw];
    const bids=activeOffers(groups,collection,Date.now(),cfg.minOfferSeconds);
    return {bids,count:groups.reduce((n,g)=>n+g.offers.length,0)};
  };
  const broad=b=>!Object.values(b.scope).some(values=>values.length);
  let first;
  if(!splitBooks.has(collection)){
    first=await read();
    if(first.count<100)return first.bids;
    splitBooks.add(collection);
  }
  const pages=[];
  for(const scope of ['broad','trait']){
    const matches=b=>broad(b)===(scope==='broad');
    if(first?.bids.filter(matches).length===100){
      pages.push(first);
      continue;
    }
    try { pages.push(await read(scope)); }
    catch(err){
      if(err.fatal || err.paused)throw err;
      if(!pages.length && !first)throw err;
      console.error('Portals · неполная выдача заявок '+scope+': '+err.message);
      if(first)pages.push({bids:first.bids.filter(matches),count:100});
    }
  }
  if(pages.length===2 && pages[0].count+pages[1].count<100)splitBooks.delete(collection);
  return activeOffers(pages.map(p=>({offers:p.bids})),collection,Date.now(),cfg.minOfferSeconds);
}
async function lots(api, query) {
  const raw = await api('nfts/search', query);
  if (!Array.isArray(raw.results)) throw Error('Portals: неизвестный формат выдачи лотов.');
  return raw.results;
}
export async function inspect(api, c, cfg, fee, round, skip = () => false, rates = {}, seen = () => false) {
  const offers = await offersFor(api,c.id,cfg);
  const found = new Map();
  const queries = queriesFor(offers,c.id,cfg,fee,round);
  // Newly listed sellers may match traits outside this round's rotating searches.
  let recentLots=[];
  try {
    recentLots=(await lots(api,{collection_id:c.id,status:'listed',is_owned:'false',
      sort_by:'listed_at desc',limit:String(cfg.lotsPerSearch)})).filter(g=>g?.collection_id===c.id &&
      !g.bundle_id && !g.fiat_purchase_in_progress && Number.isSafeInteger(g.external_collection_number) &&
      g.external_collection_number>0 && /^\d+(?:\.\d{1,9})?$/.test(String(g.price)) && units(g.price)>0n);
  } catch(err) {
    if(err.fatal || err.paused)throw err;
    console.error('Portals · свежие лоты: '+err.message);
  }
  for(const gift of recentLots){
    const signal=evaluate(gift,offers,fee,cfg,Date.now());
    if(signal && meetsRubleFloor(signal.profit,'GRAM',rates,cfg.minRub) && !skip(signal))found.set(gift.id,signal);
  }
  for (const query of queries) {
    for (const gift of await lots(api,query)) {
      const signal = evaluate(gift,offers,fee,cfg,Date.now());
      if (signal && meetsRubleFloor(signal.profit,'GRAM',rates,cfg.minRub) && !skip(signal)) found.set(gift.id,signal);
    }
  }
  const candidates = [...found.values()].sort((a,b) => Number(seen(a))-Number(seen(b)) ||
    (units(a.profit) > units(b.profit) ? -1 : units(a.profit) < units(b.profit) ? 1 : 0));
  // One alert per collection per pass: competing gifts can consume the same bid.
  for (const candidate of candidates.slice(0,3)) {
    const fresh = await recheck(api,candidate,cfg,fee,rates);
    if (fresh && !skip(fresh)) return {signal:fresh, offers:offers.length, scopes:queries.length, bids:offers,recentLots};
  }
  return {signal:null, offers:offers.length, scopes:queries.length, bids:offers,recentLots};
}
export async function recheck(api, previous, cfg, fee, rates = {}) {
  const started = Date.now();
  const gifts = await lots(api,{ids:previous.giftId, collection_id:previous.collectionId, status:'listed', is_owned:'false', limit:'1'});
  const gift = gifts.find(g => g.id === previous.giftId && g.collection_id === previous.collectionId);
  if (!gift) return null;
  const offers = await offersFor(api,previous.collectionId,cfg);
  if (Date.now() - started > 12000) throw Error('Проверка двух цен заняла больше 12 секунд. Нужен свежий снимок рынка.');
  const signal=evaluate(gift,offers,fee,cfg,Date.now(),previous.offerId);
  return signal && meetsRubleFloor(signal.profit,'GRAM',rates,cfg.minRub)?signal:null;
}
export function feeFor(collection, marketFee) {
  return collection.zero_commission === true ? 0n : marketFee;
}
export async function catalog(api) {
  const config = await api('market/config');
  const asOf = Date.now();
  const fee = baseFee(config);
  const data = await api('collection-offers/collections');
  if (!Array.isArray(data.collections)) throw Error('Portals: отсутствует список коллекций.');
  return {data, fee, rates:{RUB:config.rub_course,USD:config.usd_course,asOf}};
}
