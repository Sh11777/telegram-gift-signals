import {display, netAfterFee, ratePerGram, units, uuid} from './market.mjs';

const checkpoints = [15,30,60];
const lastSampleSeconds = 120;
const one = units('1');
const min = (a,b) => a<b ? a : b;
const scopeFields = {models:'model',backdrops:'backdrop',symbols:'symbol'};
const dayMs = 86400000;

function limit(value) {
  return /^\d+(?:\.\d{1,9})?$/.test(String(value)) ? units(value) : null;
}

function costAllowance(input, bid) {
  const {cost,cap,minProfit,roi,fee} = input;
  const proceeds = netAfterFee(bid,fee);
  const afterFloor = proceeds-cost-minProfit;
  const afterReturn = proceeds*100n*one/(100n*one+roi)-cost;
  const afterBudget = cap === null ? afterFloor : cap-cost;
  return min(afterBudget,min(afterFloor,afterReturn));
}

function matchingOffer(offer, gift, now) {
  return (offer.expires_at == null || Date.parse(offer.expires_at)>now) &&
    (offer.available_nfts == null || offer.available_nfts>0) &&
    Object.entries(offer.scope).every(([key,values])=>!values.length || values.includes(gift.traits[scopeFields[key]]));
}

export function getgemsRouteMonitor(record, limits, clock = Date.now) {
  const seen = new Map(), pending = new Map();
  const rubLimits = [limit(limits?.maxBuyRub),limit(limits?.budgetRub)].filter(n=>n!==null);
  const capRub = rubLimits.length ? rubLimits.reduce(min) : null;
  return {
    restore(event) {
      if (event.type === 'getgems-route-start' && typeof event.key === 'string' &&
          event.at > clock()-dayMs) seen.set(event.key,event.at);
    },
    track(collection, match, cfg, rates) {
      const {ask,bid} = match;
      if (ask.feed !== 'ton-sale' || ask.venue !== 'getgems' || ask.currency !== 'TON' ||
          bid.source !== 'Portals' || bid.currency !== 'GRAM' || !uuid(collection.id) ||
          !uuid(bid.id) || !ask.saleId || !ask.id || pending.size >= 24) return;
      const at = clock(), key = ask.saleId+'/'+ask.price;
      const last = seen.get(key);
      if (last !== undefined && at-last<dayMs) return;
      const rub = ratePerGram('RUB',rates);
      if (rub <= 0n) return;
      const rubFloor = limit(limits?.minProfitRub) ?? cfg.minRub;
      const minRub = rubFloor > cfg.minRub ? rubFloor : cfg.minRub;
      const fromRub = (minRub*one+rub-1n)/rub;
      const rubCapGram = capRub === null ? null : capRub*one/rub;
      const capGram = cfg.cap === null ? rubCapGram : rubCapGram === null ? cfg.cap : min(rubCapGram,cfg.cap);
      const gift = {key,at,collection,traits:ask.traits,number:ask.number,askPrice:ask.price,
        offerId:bid.id,offerPrice:bid.price,fee:bid.saleFee,cost:units(ask.price)+cfg.extra,
        minProfit:fromRub>cfg.min ? fromRub : cfg.min,roi:cfg.roi,cap:capGram,after:checkpoints[0]};
      const allowance = costAllowance(gift,units(bid.price));
      if (allowance < 0n) return;
      record('getgems-route-start',{key,collection:collection.name,number:ask.number,ask:ask.price,
        offer:bid.price,transferAllowanceGram:display(allowance)});
      seen.set(key,at);
      pending.set(key,gift);
    },
    async check(readOffers, allowed) {
      const now = clock();
      for (const [k,value] of seen) if (now-value>=dayMs) seen.delete(k);
      for (const [k,gift] of pending) if (now-gift.at>=lastSampleSeconds*1000) pending.delete(k);
      const due = [...pending.values()].filter(gift=>now-gift.at>=gift.after*1000);
      if (!due.length || !allowed()) return;
      const collectionId = due[0].collection.id;
      const offers = await readOffers(collectionId);
      if (!allowed()) return;
      const observedAt = clock();
      for (const gift of due.filter(item=>item.collection.id===collectionId)) {
        const elapsedSeconds = Math.floor((observedAt-gift.at)/1000);
        const next = checkpoints.find(seconds=>seconds>elapsedSeconds);
        if (next === undefined) pending.delete(gift.key);
        else gift.after = next;
        if (elapsedSeconds >= lastSampleSeconds) continue;
        const matching = offers.filter(offer=>matchingOffer(offer,gift,observedAt));
        const original = matching.find(offer=>offer.id===gift.offerId);
        const best = matching.reduce((top,offer)=>!top || offer.bid>top.bid ? offer : top,null);
        record('getgems-route-check',{key:gift.key,elapsedSeconds,
          checkpointSeconds:checkpoints.findLast(seconds=>seconds<=elapsedSeconds),
          originalAmount:original?.amount ?? null,bestAmount:best?.amount ?? null,
          originalPriceUnchanged:original?.amount === gift.offerPrice,
          transferAllowanceGram:best ? display(costAllowance(gift,best.bid)) : null});
      }
    },
  };
}
