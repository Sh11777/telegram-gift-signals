// Prices are stored as integer billionths of a GRAM. Never round a fee down.
const UNIT = 1_000_000_000n;
export const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const fields = {models: 'model', backdrops: 'backdrop', symbols: 'symbol'};
export function units(value) {
  const s = String(value);
  if (!/^\d+(?:\.\d{1,9})?$/.test(s)) throw Error('Некорректная десятичная сумма: ' + s.slice(0, 40));
  const [whole, fraction = ''] = s.split('.');
  return BigInt(whole) * UNIT + BigInt(fraction.padEnd(9, '0'));
}
export function display(amount) {
  if (amount < 0n) return '-' + display(-amount);
  const frac = (amount % UNIT).toString().padStart(9, '0').replace(/0+$/, '');
  return String(amount / UNIT) + (frac ? '.' + frac : '');
}
export function ratePerGram(currency,rates = {}) {
  if (currency === 'GRAM' || currency === 'TON') return UNIT;
  const value = rates[currency];
  return /^\d+(?:\.\d{1,9})?$/.test(String(value)) ? units(value) : 0n;
}

export function meetsRubleFloor(profit,currency,rates = {},minimum = 0n) {
  let value;
  try { value=units(profit); } catch { return false; }
  if(value<=0n)return false;
  if(minimum===0n)return true;
  if(currency==='RUB')return value>=minimum;
  const rub=ratePerGram('RUB',rates),source=ratePerGram(currency,rates);
  return rub>0n && source>0n && value*rub>=minimum*source;
}

const rubleGroups = new Intl.NumberFormat('ru-RU',{useGrouping:true});
function rubleAmount(amount,currency,rates) {
  const value = units(amount);
  const rub = currency === 'RUB' ? UNIT : ratePerGram('RUB',rates);
  const source = currency === 'RUB' ? UNIT : ratePerGram(currency,rates);
  if (!rub || !source) return 'нет курса '+currency+' → ₽';
  const numerator = value * rub * 100n;
  const denominator = UNIT * source;
  if (numerator > 0n && numerator < denominator) return '< 0,01 ₽';
  const cents = (numerator + denominator / 2n) / denominator;
  return rubleGroups.format(cents / 100n)+','+String(cents % 100n).padStart(2,'0')+' ₽';
}

export function quotedPrice(price,currency,rates = {}) {
  const rubles = rubleAmount(price,currency,rates);
  if (currency === 'RUB') return rubles;
  const nativePrice = String(price).replace('.',',')+' '+currency;
  return rubles.startsWith('нет курса') ? nativePrice+' (нет курса ₽)' : nativePrice+' · '+rubles;
}

function rateNote(currencies,rates) {
  const rate = ratePerGram('RUB',rates);
  if (!rate || !currencies.some(c=>c!=='RUB' && ratePerGram(c,rates)>0n)) return '';
  const time = rates.asOf ? new Date(rates.asOf).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'})+' МСК' : '';
  return 'Курс Portals'+(time?' на '+time:'')+' · 1 GRAM ≈ '+display(rate).replace('.',',')+' ₽';
}

export function shortSignal(name,number,ask,bid,result,currency,rates = {},preliminary = false) {
  const quoteLine=(action,q)=>{
    const minutes=Math.floor((Date.now()-q.seenAt)/60000);
    const age=minutes>=1?' · '+minutes+' мин назад':'';
    const ref=q.feed==='swift' && q.side==='bid' && q.button!=='Открыть заявку' ? ' · ID '+q.id : '';
    return action+' · '+q.source+' · '+quotedPrice(q.price,q.currency,rates)+age+ref;
  };
  return [name+' #'+number,
    quoteLine('Купить',ask),quoteLine('Продать',bid),
      ask.feed==='ygift'?'Сверь цену в Telegram · '+ask.credit:'',
      ask.feed==='see' ? 'Данные: https://see.tg'+(ask.venue==='telegram'?'':' · Сверь цену на площадке по номеру подарка.') : '',
    (preliminary ? 'Остаток до переноса и других сборов' : 'Прибыль после комиссии')+' · '+quotedPrice(result,currency,rates),
    rateNote([ask.currency,bid.currency,currency],rates),
  ].filter(Boolean).join('\n');
}

export function rubleSummary(ask,bid,result,currency,rates = {},preliminary = false) {
  const lines = [
    'В рублях · покупка '+rubleAmount(ask.price,ask.currency,rates)+' · продажа '+rubleAmount(bid.price,bid.currency,rates),
    (preliminary ? 'Остаток до непроверенных расходов' : 'Расчётная чистая прибыль')+' · '+rubleAmount(result,currency,rates),
  ];
  lines.push(rateNote([ask.currency,bid.currency,currency],rates));
  return lines.filter(Boolean).join('\n');
}
export function settings(raw) {
  const limits = {autoCollectionCount: [1, 25], minOfferSeconds: [0, 3600],
    scopeSearchesPerCollection: [1, 100], lotsPerSearch: [1, 100],
    pauseBetweenCyclesSeconds: [1, 3600], paperCheckSeconds: [1, 86400]};
  for (const [k, [lo, hi]] of Object.entries(limits)) {
    if (!Number.isInteger(raw[k]) || raw[k] < lo || raw[k] > hi) throw Error('Проверь настройку ' + k);
  }
  if (!Array.isArray(raw.collections) || !raw.collections.every(n => typeof n === 'string' && n.trim()))
    throw Error('collections должен содержать список названий.');
  return {...raw, cap: raw.maxBuyGram == null ? null : units(raw.maxBuyGram), min: units(raw.minProfitGram),minRub:units(raw.minProfitRub ?? '0'),
      minLead:units(raw.minLeadRub ?? '0'),roi: units(raw.minReturnPercent), extra: units(raw.extraCostGram)};
}
export function crossSettings(cfg) {
  return cfg.minLead>cfg.minRub?{...cfg,minRub:cfg.minLead}:cfg;
}
export function baseFee(config) {
  const fee = units(config.commission);
  if (fee >= UNIT) throw Error('Portals вернул неизвестный формат комиссии.');
  return fee;
}
export function netAfterFee(bid, fee) {
  return bid - (bid * fee + UNIT - 1n) / UNIT;
}
export function collectionsForScan(data, cfg, visits = new Map()) {
  if (!Array.isArray(data.collections)) throw Error('Portals: неизвестный формат списка коллекций.');
  const eligible = data.collections.filter(c => uuid(c.id) && c.name);
  if (!cfg.collections.length) {
    const lastRound = id => visits.get(id)?.round ?? -1;
    return eligible.sort((a,b) => lastRound(a.id) - lastRound(b.id) ||
      Number(b.day_volume || 0) - Number(a.day_volume || 0)).slice(0,cfg.autoCollectionCount);
  }
  const chosen = cfg.collections.map(name => {
    const key = name.trim().toLowerCase();
    const c = eligible.find(c => [c.id, c.name, c.short_name].some(v => v?.toLowerCase() === key));
    if (!c) throw Error('Нет коллекции с офферами: ' + name + '. Проверь название или очисти collections.');
    return c;
  });
  return [...new Map(chosen.map(c => [c.id, c])).values()];
}
function allowedScope(scope) {
  return scope && typeof scope === 'object' && !Array.isArray(scope) &&
    Object.entries(scope).every(([key, vals]) => Object.hasOwn(fields, key) &&
      Array.isArray(vals) && vals.every(v => typeof v === 'string' && v.length));
}
function overlaps(scope, gift) {
  return Object.entries(scope).every(([key, vals]) => !vals.length ||
    gift.attributes.some(a => a.type === fields[key] && vals.includes(a.value)));
}
export function activeOffers(payload, collection, now, minSeconds) {
  const groups = Array.isArray(payload) ? payload : [payload];
  if (!groups.every(g => g && Array.isArray(g.offers))) throw Error('Portals: неизвестный формат заявок.');
  const rows = groups.flatMap(g => g.offers).filter(o => o && uuid(o.id) && o.collection_id === collection &&
    o.status === 'pending' && o.sender_id == null && allowedScope(o.scope) &&
    Number.isInteger(o.current_nfts) && Number.isInteger(o.max_nfts) && o.current_nfts >= 0 && o.max_nfts > o.current_nfts &&
    (o.expires_at == null || Date.parse(o.expires_at) > now + minSeconds * 1000));
  return [...new Map(rows.map(o => [o.id,o])).values()].map(o => ({...o, bid: units(o.amount)}))
    .filter(o => o.bid > 0n).sort((a,b) => a.bid > b.bid ? -1 : a.bid < b.bid ? 1 : 0);
}
export function queriesFor(offers, collection, cfg, fee, round) {
  const scopes = new Map();
  for (const offer of offers) {
    const after = netAfterFee(offer.bid, fee);
    const maxCost = after - cfg.min - cfg.extra;
    if (maxCost <= 0n) continue;
    const key = JSON.stringify(Object.keys(fields).map(k => [...(offer.scope[k] || [])].sort()));
    if (scopes.has(key)) continue;
    const query = {collection_id: collection, status: 'listed', is_owned: 'false',
      sort_by: 'price asc', limit: String(cfg.lotsPerSearch), max_price: display(cfg.cap !== null && cfg.cap < maxCost ? cfg.cap : maxCost)};
    for (const k of Object.keys(fields)) if (offer.scope[k]?.length) query['filter_by_' + k] = offer.scope[k];
    scopes.set(key, query);
  }
  const all = [...scopes.values()];
  if (all.length <= cfg.scopeSearchesPerCollection) return all;
  const general=all.find(q=>!Object.keys(q).some(k=>k.startsWith('filter_by_')));
  const fixed=general && cfg.scopeSearchesPerCollection>1 ? [general] : [];
  const rotating=fixed.length?all.filter(q=>q!==general):all;
  const slots=cfg.scopeSearchesPerCollection-fixed.length;
  const offset = (round * slots) % rotating.length;
  return [...fixed,...Array.from({length:slots},(_,i)=>rotating[(offset+i)%rotating.length])];
}
export function evaluate(gift, offers, fee, cfg, now, pinnedId) {
  if (!gift || !uuid(gift.id) || !uuid(gift.collection_id) || gift.status !== 'listed' ||
      gift.is_owned !== false || gift.bundle_id || gift.fiat_purchase_in_progress || !Array.isArray(gift.attributes) || !gift.price ||
      (gift.unlocks_at != null && !(Date.parse(gift.unlocks_at) <= now))) return null;
  const ask = units(gift.price);
  if (ask <= 0n || (cfg.cap !== null && ask > cfg.cap)) return null;
  const matching = offers.filter(o => o.collection_id === gift.collection_id &&
    (o.expires_at == null || Date.parse(o.expires_at) > now + cfg.minOfferSeconds * 1000) && overlaps(o.scope, gift));
  const offer = pinnedId ? matching.find(o => o.id === pinnedId) : matching[0];
  if (!offer) return null;
  const proceeds = netAfterFee(offer.bid, fee);
  const cost = ask + cfg.extra;
  const profit = proceeds - cost;
  if (profit <= 0n || profit < cfg.min || profit * 100n * UNIT < cost * cfg.roi) return null;
  const backup = matching.find(o => o.id !== offer.id);
  return {giftId: gift.id, collectionId: gift.collection_id, name: gift.name, number: gift.external_collection_number,
    traits: Object.fromEntries(gift.attributes.map(a => [a.type,a.value])), offerId: offer.id, scope: offer.scope,
    remaining: offer.max_nfts - offer.current_nfts, expires: offer.expires_at || null,
    ask: display(ask), bid: display(offer.bid), fee: display(offer.bid-proceeds), extra: display(cfg.extra),
    profit: display(profit), backupBid: backup ? display(backup.bid) : null,
    backupProfit: backup ? display(netAfterFee(backup.bid,fee) - cost) : null};
}
