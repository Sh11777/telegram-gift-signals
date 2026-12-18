import {readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {display, meetsRubleFloor, netAfterFee, ratePerGram, units, uuid} from './market.mjs';
import {feeFor} from './portals.mjs';

const one = units('1');
const amount = value => typeof value === 'string' && /^\d+(?:\.\d{1,9})?$/.test(value) ? units(value) : null;
const unavailable = new Set([400,404,409,422]);
const rejected = new Set([400,401,403,404,409,422,429]);
const openPhases = new Set(['buying','owned','selling']);

function readJson(path, fallback) {
  try { return JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,'')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return fallback;
  }
}

function activeOffer(offer) {
  return uuid(offer?.id) && offer.status === 'pending' && amount(offer.amount) > 0n &&
    (offer.expires_at == null || Date.parse(offer.expires_at) > Date.now());
}

async function bestCollectionOffer(api, gift) {
  const {collectionId,traits} = gift;
  const item = {collection_id:collectionId,model:traits.model,backdrop:traits.backdrop};
  if (!item.model || !item.backdrop) throw Error('Quick Sale: не хватает атрибутов подарка.');
  if (traits.symbol) item.symbol = traits.symbol;
  const data = await api.post('collection-offers/best',{items:[item]});
  const row = data?.items?.[0];
  if (row?.collection_id !== collectionId || row.model !== item.model || row.backdrop !== item.backdrop ||
      (row.symbol ?? undefined) !== item.symbol || row.offer === undefined)
    throw Error('Quick Sale: неизвестный ответ о лучшем оффере.');
  const offer = row.offer;
  return activeOffer(offer) && offer.collection_id === collectionId && offer.sender_id == null &&
    offer.available_nfts > 0 ? {id:offer.id,amount:offer.amount,kind:'collection'} : null;
}

async function bestExit(api, gift) {
  const [book,collection] = await Promise.all([api('offers/nft/'+gift.giftId),bestCollectionOffer(api,gift)]);
  if (book?.nft?.id !== gift.giftId || book.nft.collection_id !== gift.collectionId ||
      !Array.isArray(book.offers)) throw Error('Quick Sale: неизвестный ответ об офферах подарка.');
  if (!['listed','unlisted'].includes(book.nft.status)) throw Error('Quick Sale: подарок пока недоступен для продажи.');
  let best = collection;
  for (const offer of book.offers) {
    if (offer.nft_id !== gift.giftId || !activeOffer(offer)) continue;
    if (!best || units(offer.amount) > units(best.amount))
      best = {id:offer.id,amount:offer.amount,kind:'gift'};
  }
  return best;
}

async function buy(api, gift, allowed) {
  const data = await api.post('nfts',{nft_details:[{id:gift.giftId,price:gift.ask}]},allowed);
  if (data?.total_requested !== 1) throw Error('Quick Sale: неизвестный результат покупки.');
  if (data.total_purchased === 0 && data.total_failed === 1) return false;
  const result = data.purchase_results?.find(row => row.id === gift.giftId);
  if (data.total_purchased === 1 && result?.status === 'success' && amount(data.total_spent) === units(gift.ask)) return true;
  throw Error('Quick Sale: результат покупки требует сверки.');
}

async function accept(api, gift, offer, allowed) {
  const path = offer.kind === 'collection' ? 'collection-offers/' : 'offers/';
  const body = {amount:offer.amount};
  if (offer.kind === 'collection') body.nft_ids = [gift.giftId];
  const result = await api.post(path+offer.id+'/accept',body,allowed);
  if (result !== null) throw Error('Quick Sale: результат продажи требует сверки.');
}

export function readPortalsTradingConfig(dir) {
  return readJson(join(dir,'portals-trading.json'),null);
}

export function loadPortalsTrading(dir, api, record, {
  config = readPortalsTradingConfig(dir), notifyWaiting,
} = {}) {
  if (config?.enabled !== true) return null;
  const maxBuy = amount(config.maxBuyRub), budget = amount(config.budgetRub);
  const minProfit = amount(config.minProfitRub), reserve = amount(config.reserveGram);
  if (!(maxBuy > 0n && budget > 0n && minProfit > 0n) || reserve === null)
    throw Error('Quick Sale: проверь maxBuyRub, budgetRub, minProfitRub и reserveGram.');

  const stateFile = join(dir,'portals-positions.json');
  const stored = readJson(stateFile,[]);
  if (!Array.isArray(stored) || stored.some(gift => !uuid(gift?.giftId) || !uuid(gift.collectionId) ||
      !openPhases.has(gift.phase) || !(amount(gift.ask)>0n && amount(gift.cost)>=amount(gift.ask)) ||
      typeof gift.cost !== 'string' || !Number.isFinite(gift.startedAt) ||
      (gift.offer && (!uuid(gift.offer.id) || !(amount(gift.offer.amount)>0n) ||
        !['collection','gift'].includes(gift.offer.kind))) ||
      (gift.phase === 'selling' && (!gift.offer || !Number.isFinite(gift.saleAt) ||
        amount(gift.saleFee) === null || units(gift.saleFee) >= one))))
    throw Error('Quick Sale: проверь журнал открытых сделок.');
  let positions = new Map(stored.map(gift => [gift.giftId,gift]));

  function save(gift, phase, changes = {}) {
    const updated = {...gift,...changes,phase};
    const next = new Map(positions);
    if (phase) next.set(gift.giftId,updated);
    else next.delete(gift.giftId);
    const temp = stateFile+'.'+process.pid+'.tmp';
    writeFileSync(temp,JSON.stringify([...next.values()])+'\n',{mode:0o600,flush:true});
    renameSync(temp,stateFile);
    positions = next;
    return updated;
  }

  function logTrade(gift,status,occurredAt,fields={}) {
    record('trade',{status,giftId:gift.giftId,tradeId:gift.giftId+'/'+gift.startedAt,giftName:gift.name,
      venue:'Portals',number:gift.number,paid:gift.ask,cost:gift.cost,occurredAt,...fields});
  }

  function sold(gift, offer, fee, occurredAt=Date.now(), recovered=false) {
    const net = netAfterFee(units(offer.amount),fee);
    logTrade(gift,'sold',occurredAt,{offerId:offer.id,soldFor:offer.amount,net:display(net),
      profit:display(net-units(gift.cost)),recovered});
    save(gift,null);
    console.log('Quick Sale · продажа '+gift.giftId+' · результат '+display(net-units(gift.cost))+' GRAM.');
  }

  async function waitingForOffer(gift, collection) {
    if (!gift.waitingLogged) {
      gift = save(gift,'owned',{waitingLogged:true});
      record('trade',{status:'waiting-offer',giftId:gift.giftId,paid:gift.ask});
      console.log('Quick Sale · '+collection.name+' #'+gift.number+' ждёт покупателя.');
    }
    if (!notifyWaiting || gift.waitingNotified) return;
    try { await notifyWaiting(gift,collection); }
    catch(error) {
      console.error('Quick Sale · уведомление владельцу: '+error.message);
      return;
    }
    save(gift,'owned',{waitingNotified:true});
  }

  async function close(gift, cat, allowed) {
    const collection = cat.data.collections.find(c => c.id === gift.collectionId);
    if (!collection || !allowed()) return;
    const fee = feeFor(collection,cat.fee);
    let offer = gift.offer ?? await bestExit(api,gift);
    for (let attempt = 0; offer && attempt < 2 && allowed(); attempt++) {
      gift = save(gift,'selling',{offer,saleAt:Date.now(),saleFee:display(fee)});
      try { await accept(api,gift,offer,allowed); }
      catch (error) {
        if (error.unsent) {
          save(gift,'owned');
          if (error.paused) return;
          throw error;
        }
        if (rejected.has(error.status)) gift = save(gift,'owned',{offer:null});
        if (!unavailable.has(error.status)) throw error;
        if (attempt || !allowed()) return;
        const fresh = await bestExit(api,gift);
        if (fresh?.id === offer.id && units(fresh.amount) === units(offer.amount)) return;
        offer = fresh;
        continue;
      }
      sold(gift,offer,fee);
      return;
    }
    if (!offer && allowed()) await waitingForOffer(gift,collection);
  }

  async function reconcile(gift, cat, allowed) {
    if (gift.phase === 'owned') return close(gift,cat,allowed);
    const buying = gift.phase === 'buying';
    const started = buying ? gift.startedAt : gift.saleAt;
    const result = await api('users/actions',{action_types:buying?'buy':'sell',
      collection_id:gift.collectionId,external_collection_number:String(gift.number),limit:'20'});
    if (!Array.isArray(result?.actions)) throw Error('Quick Sale: история операций недоступна.');
    const confirmed = result.actions.find(action => action.type === 'purchase' &&
      action.nft_id === gift.giftId && Date.parse(action.created_at) >= Math.floor(started/1000)*1000 &&
      (buying ? action.initiator_user_id : action.target_user_id) != null &&
      amount(action.amount) === units(buying ? gift.ask : gift.offer.amount));
    if (!confirmed) return;
    const at = Date.parse(confirmed.created_at);
    if (!buying) { sold(gift,gift.offer,units(gift.saleFee),at,true); return; }
    logTrade(gift,'bought',at,{offerId:gift.offer?.id,recovered:true});
    return close(save(gift,'owned'),cat,allowed);
  }

  return {
    get openCount() { return positions.size; },
    async resume(cat, allowed) {
      for (const gift of positions.values()) {
        if (!allowed()) break;
        try { await reconcile(gift,cat,allowed); }
        catch (error) {
          if (error.fatal) throw error;
          console.error('Quick Sale · открытая сделка '+gift.giftId+' · '+error.message);
        }
      }
    },
    async trade(signal, cat, cfg, allowed) {
      const {giftId,collectionId,traits,ask,number,offerId} = signal;
      if (!allowed() || positions.has(giftId) || !Number.isSafeInteger(number) || number<1 ||
          [...positions.values()].some(gift => gift.phase !== 'owned')) return;
      const collection = cat.data.collections.find(c => c.id === collectionId);
      const rate = ratePerGram('RUB',cat.rates);
      const cost = units(ask)+cfg.extra;
      if (!collection || rate === 0n || !(Date.now()-cat.rates.asOf <= 60000) ||
          cost*rate > maxBuy*one || (cfg.cap !== null && cost>cfg.cap)) return;
      const used = [...positions.values()].reduce((total,gift) => total+units(gift.cost),0n);
      const wallet = await api('users/wallets/');
      const balance = amount(wallet?.balance), frozen = amount(wallet?.frozen_funds);
      if (balance === null || frozen === null) throw Error('Quick Sale: не удалось проверить баланс.');
      if (balance<cost || balance+frozen-cost<reserve || (used+frozen+cost)*rate>budget*one || !allowed()) return;
      const fee = feeFor(collection,cat.fee);
      const offer = await bestCollectionOffer(api,{collectionId,traits});
      if (!offer || offer.id !== offerId || !allowed()) return;
      const profit = netAfterFee(units(offer.amount),fee)-cost;
      const minimum = minProfit > cfg.minRub ? minProfit : cfg.minRub;
      if (profit < cfg.min || !meetsRubleFloor(display(profit),'GRAM',cat.rates,minimum) ||
          profit*100n*one < cost*cfg.roi || Date.now()-cat.rates.asOf>60000) return;

      let gift = save({giftId,collectionId,traits,name:signal.name,number,ask,cost:display(cost),startedAt:Date.now()},'buying',{offer});
      let purchased;
      const checkedAt = Date.now();
      try { purchased = await buy(api,gift,()=>allowed() && Date.now()-checkedAt <= 12000 &&
        Date.now()-cat.rates.asOf <= 60000); }
      catch (error) {
        if (error.unsent || rejected.has(error.status)) save(gift,null);
        if (error.paused) return;
        throw error;
      }
      if (!purchased) { save(gift,null); return; }
      logTrade(gift,'bought',Date.now(),{offerId:offer.id});
      gift = save(gift,'owned');
      try { await close(gift,cat,allowed); }
      catch(error) {
        if (error.fatal) throw error;
        console.error('Quick Sale · открытая сделка '+giftId+' · '+error.message);
      }
      return true;
    },
  };
}
