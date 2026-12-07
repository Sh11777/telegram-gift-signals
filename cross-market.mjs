import {display, netAfterFee, units, uuid, ratePerGram as rate, rubleSummary, meetsRubleFloor} from './market.mjs';
import {offersFor,collectionLink} from './portals.mjs';
import {readFragmentGift} from './public-market.mjs';
import {readChatPost} from './chat-feed.mjs';

const one = units('1');
const normal = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
export const collectionKey = name => normal(name).replace(/[\s'’‐‑-]/gu,'');
const native = currency => ['GRAM','TON'].includes(currency) ? 'GRAM' : currency;
const attributes = {model:'models',backdrop:'backdrops',symbol:'symbols'};

function live(quote, now) {
  const maxAge = quote.venue ? 30 * 60000 :
    quote.source === 'Fragment' || quote.source === 'Portals' ? 5 * 60000 : 86400000;
  return Number.isFinite(quote.seenAt) && quote.seenAt <= now &&
    now - quote.seenAt <= maxAge &&
    (quote.expiresAt == null || quote.expiresAt > now) && /^https:\/\//.test(quote.url);
}

function compatible(ask,bid,allowMissing) {
  if (!Number.isSafeInteger(ask.number) || ask.number < 1 ||
      collectionKey(ask.collection) !== collectionKey(bid.collection) ||
      (bid.number != null && bid.number !== ask.number) || ask.url === bid.url ||
      (ask.venue && ask.venue===bid.venue) || (ask.venue === 'portals' && bid.source==='Portals')) return false;
  for (const [trait,values] of Object.entries(bid.traits)) {
    if (!Object.hasOwn(attributes,trait)) return false;
    const accepted = Array.isArray(values) ? values : [values];
    if (!accepted.length) continue;
    const actual = ask.traits[trait];
    if (actual == null && allowMissing) continue;
    if (!actual || !accepted.some(v => normal(v) === normal(actual))) return false;
  }
  return true;
}

export function compareQuotes(ask,bid,cfg,rates = {},now = Date.now(),allowMissing = false) {
  if (ask.side !== 'ask' || bid.side !== 'bid' || !live(ask,now) || !live(bid,now) ||
      !compatible(ask,bid,allowMissing)) return null;
  const askRate = rate(ask.currency,rates), bidRate = rate(bid.currency,rates);
  const convert = askRate > 0n && bidRate > 0n;
  if (!convert && (native(ask.currency) !== native(bid.currency) || cfg.extra > 0n)) return null;
  const a = units(ask.price), b = units(bid.price);
  if (a <= 0n || b <= 0n) return null;
  const price = convert ? (a * one + askRate - 1n) / askRate : a;
  const proceeds = netAfterFee(b,bid.saleFee ?? 0n);
  const grossBid = convert ? b * one / bidRate : b;
  const netBid = convert ? proceeds * one / bidRate : proceeds;
  const exitFee = ask.source==='Portals' && bid.source!=='Portals' ? units('0.35') : 0n;
  const left = netBid - price - cfg.extra - exitFee;
  if (left <= 0n) return null;
  const currency = convert ? 'GRAM' : native(ask.currency);
  if(!meetsRubleFloor(display(left),currency,rates,cfg.minRub))return null;
  if ((currency==='GRAM' && ((cfg.cap!=null && price>cfg.cap) || left<cfg.min)) ||
      left*100n*one < (price+cfg.extra)*cfg.roi) return null;
  const fx = [...new Set([ask.currency,bid.currency])].filter(c => convert && native(c) !== 'GRAM')
    .map(c => '1 GRAM ≈ ' + display(rate(c,rates)) + ' ' + c).join(', ');
  return {ask,bid,currency,room:display(left),knownFees:display(grossBid-netBid+cfg.extra+exitFee),fx};
}

function encodeIds(collection,id) {
  return [collection,id].map(value => Buffer.from(value.replaceAll('-',''),'hex').toString('base64url')).join('');
}
export function decodeBid(payload) {
  if (!/^[\w-]{44}$/.test(payload)) return null;
  return [payload.slice(0,22),payload.slice(22)].map(part => Buffer.from(part,'base64url').toString('hex')
    .replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5'));
}
export function bidLink(collectionId,offerId,botName) {
  return 'https://t.me/'+botName+'?start=bid_'+encodeIds(collectionId,offerId);
}
export function portalBidQuote(c,b,fee,botName,seenAt) {
  const traits = {};
  for (const [key,plural] of Object.entries(attributes)) if (b.scope[plural]?.length) traits[key]=b.scope[plural];
  return {side:'bid',source:'Portals',collection:c.name,number:null,traits,price:display(b.bid),
    currency:'GRAM',seenAt,expiresAt:b.expires_at == null ? null : Date.parse(b.expires_at),saleFee:fee,id:b.id,
    url:botName ? bidLink(c.id,b.id,botName) : collectionLink(c.id)};
}

function portalAsk(c,g) {
  if (!uuid(g.id) || !Number.isSafeInteger(g.external_collection_number) || g.collection_id !== c.id ||
      g.status !== 'listed' || g.is_owned !== false || g.bundle_id || g.fiat_purchase_in_progress || !Array.isArray(g.attributes) ||
      !/^\d+(?:\.\d{1,9})?$/.test(String(g.price)) || units(g.price)<=0n ||
      (g.unlocks_at != null && !(Date.parse(g.unlocks_at) <= Date.now()))) return null;
  return {side:'ask',source:'Portals',collection:c.name,number:g.external_collection_number,
    traits:Object.fromEntries(g.attributes.map(a => [a.type,a.value])),price:g.price,currency:'GRAM',
    id:g.id,seenAt:Date.now(),url:'https://t.me/portals/market?startapp=gift_'+g.id};
}

async function listingsForBuyers(api,c,bids,cfg,recentLots) {
  const queries = new Map(), found = new Map();
  for(const gift of recentLots){
    const ask=portalAsk(c,gift);
    if(ask)found.set(ask.id,ask);
  }
  for (const bid of bids) {
    const query = {collection_id:c.id,status:'listed',is_owned:'false',sort_by:'price asc',limit:String(cfg.lotsPerSearch)};
    if (bid.number != null) {
      query.external_collection_number=String(bid.number);
      query.sort_by='external_collection_number asc';
    }
    for (const [key,value] of Object.entries(bid.traits)) {
      if (Object.hasOwn(attributes,key)) query['filter_by_'+attributes[key]]=value;
    }
    queries.set(JSON.stringify(query),query);
  }
  for (const query of queries.values()) {
    const data=await api('nfts/search',query);
    for (const g of data.results) {
      const ask=portalAsk(c,g);
      if (ask) found.set(ask.id,ask);
    }
  }
  return [...found.values()];
}

export async function crossForCollection({api,c,orders,fee,quotes,cfg,rates,botName,round=0,details=readFragmentGift,post=readChatPost,currentFeed,seenAsk=()=>false,recentLots=[]}) {
  const local = [...new Map(quotes.filter(q => collectionKey(q.collection) === collectionKey(c.name) &&
    live(q,Date.now())).map(q=>[[q.side,q.source,q.id||q.url].join('|'),q])).values()];
  if (!local.length) return [];
  const bids = local.filter(q => q.side==='bid');
  const asks = local.filter(q => q.side==='ask');
  if (api && bids.length) asks.push(...await listingsForBuyers(api,c,bids,cfg,recentLots));
  const best = new Map();
  let portalBids = orders.map(o=>portalBidQuote(c,o,fee,botName,Date.now()));
  let refreshed=false;
  const fragmentCandidates = asks.filter(a=>a.source==='Fragment' && [...bids,...portalBids].some(b=>compareQuotes(a,b,cfg,rates,Date.now(),true)));
  const detailBudget = cfg.scopeSearchesPerCollection;
  const detailUrls = new Set(Array.from({length:Math.min(detailBudget,fragmentCandidates.length)},(_,i)=>
    fragmentCandidates[(round*detailBudget+i)%fragmentCandidates.length].url));
  for (let ask of asks) {
    if (ask.source==='Fragment' && !detailUrls.has(ask.url)) continue;
    const buyers = () => ask.source==='Portals' ? bids : [...bids,...portalBids];
    const possible = buyers().filter(b => compareQuotes(ask,b,cfg,rates,Date.now(),ask.source==='Fragment'));
    if (!possible.length) continue;
    if (ask.source==='Fragment') {
      try { ask=await details(ask); }
      catch (err) { console.error('Fragment · проверка лота: '+err.message); continue; }
      if (!ask) continue;
    }
    if (ask.source!=='Portals' && !refreshed && possible.some(b=>b.source==='Portals')) {
      const freshOrders=await offersFor(api,c.id,cfg);
      portalBids=freshOrders.map(o=>portalBidQuote(c,o,fee,botName,Date.now()));
      refreshed=true;
    }
    for (const bid of buyers()) {
      const match=compareQuotes(ask,bid,cfg,rates);
      if (!match) continue;
      const key=[bid.source,bid.id || bid.url,match.currency].join('|');
      // A previously notified bargain must not hide an unseen gift for the same bid.
      const previous=best.get(key);
      if (!previous || (seenAsk(previous.ask)!==seenAsk(ask)
        ? !seenAsk(ask) : units(match.room)>units(previous.room))) best.set(key,match);
    }
  }
  const checkedPosts=new Map(), ready=[];
  async function current(q,other) {
    if(q.source==='Portals' && q.side==='ask') {
      const data=await api('nfts/search',{ids:q.id,collection_id:c.id,status:'listed',is_owned:'false',limit:'1'});
      const g=data.results.find(g=>g.id===q.id);
      return g?portalAsk(c,g):null;
    }
    if(q.source.startsWith('Bubble')) return currentFeed ? currentFeed(q) : null;
    if(q.feed) return currentFeed ? currentFeed(q) : null;
    if (!q.source.startsWith('Telegram @')) return q;
    if (!checkedPosts.has(q.url)) checkedPosts.set(q.url,post(q.url));
    return checkedPosts.get(q.url);
  }
  for (const pair of best.values()) {
    try {
      const [initial,b]=await Promise.all([current(pair.ask,pair.bid),current(pair.bid,pair.ask)]);
      const a=initial?.feed==='see'?await currentFeed(initial):initial;
      if (!a || !b) continue;
      const fresh=compareQuotes(a,b,cfg,rates);
      if (fresh) ready.push(fresh);
    } catch (e) { console.error('Повторная проверка внешнего предложения: '+e.message); }
  }
  ready.sort((a,b)=>a.currency.localeCompare(b.currency) ||
    (units(a.room)>units(b.room)?-1:units(a.room)<units(b.room)?1:0));
  const usedGifts=new Set();
  return ready.filter(m=>{
    const id=[collectionKey(m.ask.collection),m.ask.number,m.currency].join('/');
    if (usedGifts.has(id)) return false;
    usedGifts.add(id);
    return true;
  });
}

export function leadMessage(m,rates) {
  const {ask,bid,currency} = m;
  const instructions = ['Подтвердить актуальность заявки, способ передачи, сроки и оставшиеся сборы у обеих сторон.'];
  if (ask.source.startsWith('Bubble')) instructions.push('Bubble показывает плату за ранний вывод в приложении. Для сделки сейчас сверь её и итоговую цену покупки с указанным остатком.');
  if (ask.source==='Fragment') instructions.push('Проверить сеть, доступность и стоимость переноса подарка с Fragment.');
  if (ask.feed==='getgems-onchain' && bid.source==='Portals') instructions.push('Проверить перевод NFT через Fragment в Telegram, возможность сразу отправить подарок в Portals и стоимость обоих переводов.');
  if (ask.source==='Portals') instructions.push('В расчёт включён вывод подарка из Portals в Telegram за 0,35 GRAM.');
  const observed = q => new Date(q.seenAt).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  const terms=Object.entries(bid.traits).map(([k,v])=>k+' = '+[].concat(v).join(' / ')).join(', ');
  if (m.fx) instructions.push('Справочный курс Portals: '+m.fx+'. Сверить курс исполнения и плату за обмен.');
  return ['Предварительная связка · '+ask.collection+' #'+ask.number,
    'Купить · '+ask.source+' · '+ask.price+' '+ask.currency+(ask.priceRange?' (верхняя цена диапазона)':''),
    'Заявка на покупку · '+bid.source+' · '+bid.price+' '+bid.currency+(bid.priceRange?' (нижняя цена диапазона)':'')+(bid.id?' · ID '+bid.id:''),
    'Условия покупателя: '+(bid.number!=null?'экземпляр #'+bid.number:'коллекция '+bid.collection)+(terms?', '+terms:'')+'.',
    'Время данных (МСК): продавец '+observed(ask)+', покупатель '+observed(bid)+'.',
    'Учтённые расходы: '+m.knownFees+' '+currency+'. Остаток до непроверенных расходов: '+m.room+' '+currency+'.',
    rubleSummary(ask,bid,m.room,currency,rates,true),
    ...instructions,'Продавец: '+ask.url,'Покупатель: '+bid.url].join('\n');
}
