import {createHash} from 'node:crypto';
import {readFileSync, existsSync, mkdirSync, appendFileSync, createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {collectionsForScan, settings, units, rubleSummary, shortSignal, quotedPrice, netAfterFee, display} from './market.mjs';
import {catalog, portals, feeFor, inspect, recheck, sleep, offersFor} from './portals.mjs';
import {crossForCollection,decodeBid,bidLink,leadMessage,collectionKey} from './cross-market.mjs';
import {externalSources} from './external-sources.mjs';
import {parseForwardedQuote,readChatPost} from './chat-feed.mjs';
import {demoApi} from './demo.mjs';
import {pair, personalBot, signalButtons} from './telegram.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const dir = process.env.GIFT_DATA_DIR || join(root,'data');
const log = join(dir,'events.jsonl');
const signalId = s => createHash('sha256').update([s.giftId,s.offerId,s.ask,s.bid].join('/')).digest('hex').slice(0,12);
const signalText = (s,rates) => [
  (s.name || 'Подарок') + ' #' + s.number + ' · Portals',
  'Модель / фон / символ: ' + ['model','backdrop','symbol'].map(k => s.traits[k] || '—').join(' / '),
  'Купить: ' + s.ask + ' GRAM · заявка покупателя: ' + s.bid + ' GRAM',
  'Комиссия: ' + s.fee + ' · прочие расходы: ' + s.extra + ' · расчётный плюс: ' + s.profit + ' GRAM',
  rubleSummary({price:s.ask,currency:'GRAM'},{price:s.bid,currency:'GRAM'},s.profit,'GRAM',rates),
  'В заявке осталось: ' + s.remaining + ' шт. · срок: ' + (s.expires || 'бессрочно'),
  s.backupBid ? 'Следующая подходящая заявка: ' + s.backupBid + ' GRAM (результат ' + s.backupProfit + ').' : 'Другую подходящую заявку не нашли.',
  'ID заявки: ' + s.offerId
].join('\n');
const giftLink = s => 'https://t.me/portals/market?startapp=gift_' + s.giftId;
const marketLink = 'https://t.me/portals/market';
const quickSalePath = 'В Portals открой «Мои подарки» → выбери подарок → Quick Sale. Проверь сумму к получению перед подтверждением.';
function record(type, fields) {
  mkdirSync(dir,{recursive:true});
  const e = {type, at:Date.now(), ...fields};
  appendFileSync(log,JSON.stringify(e)+'\n',{mode:0o600});
  return e;
}
async function* history() {
  if (!existsSync(log)) return;
  const lines = createInterface({input:createReadStream(log,{encoding:'utf8'}),crlfDelay:Infinity});
  for await (const line of lines) {
    if (!line.trim()) continue;
    try { yield JSON.parse(line); } catch { console.warn('Пропущена повреждённая строка журнала.'); }
  }
}
async function report() {
  let hits = 0, leads = 0, checks = 0, same = 0, changed = 0, gone = 0, delayed = 0;
  for await (const e of history()) {
    if (e.type === 'signal') hits++;
    if (e.type === 'lead') leads++;
    if (e.type === 'missed') delayed++;
    if (e.type !== 'paper') continue;
    checks++;
    if (e.status === 'same') same++;
    else if (e.status === 'changed') changed++;
    else gone++;
  }
  console.log('Сигналов: ' + hits + '. Повторных наблюдений: ' + checks + '.');
  console.log('Предварительных внешних связок: '+leads+'.');
  console.log('Те же цены: ' + same + '. Цена изменилась, пороги ещё проходят: ' + changed + '. Связка исчезла или перестала проходить пороги: ' + gone + '.');
  console.log('Пропущено окно наблюдения: ' + delayed + '. Фактические секунды между чтениями записаны в журнале. Это наблюдения без сделок.');
}
function compare(old, fresh) {
  if (!fresh) return 'gone';
  return old.ask === fresh.ask && old.bid === fresh.bid && old.profit === fresh.profit ? 'same' : 'changed';
}
async function main() {
  const [mode = 'demo', code] = process.argv.slice(2);
  if (mode === 'report') return report();
  if (mode === 'telegram') return pair(process.env.GIFT_TELEGRAM_TOKEN,dir);
  if (!['demo','once','watch','check'].includes(mode)) throw Error('Команды: demo, once, watch, check КОД, report.');
  const demo = mode === 'demo';
  // The example stays reproducible after the operator customises the real filters.
  const raw = JSON.parse(readFileSync(join(root,'settings.json'),'utf8').replace(/^\uFEFF/,''));
  const cfg = settings(demo ? {...raw, collections:[], maxBuyGram:null, minProfitGram:'0',minReturnPercent:'0',extraCostGram:'0'} : raw);
  const api = demo ? demoApi : portals(process.env.GIFT_PORTALS_KEY);
  const recent = new Map(), pending = new Map(), outbox = new Map(), leadTimes = new Map();
  const external = externalSources();
  if (!demo) {
    for await (const e of history()) {
      if (Date.now()-e.at > 86400000) continue;
      if (e.type === 'signal') { recent.set(e.code,e); pending.set(e.code,e); if (e.notify) outbox.set(e.code,e); }
      if (e.type === 'paper' || e.type === 'missed') pending.delete(e.code);
      if (e.type === 'sent') outbox.delete(e.code);
      if (e.type === 'lead') leadTimes.set(e.code,{at:e.at,text:e.text});
      if (e.type === 'source-post' && e.quote) external.add(e.quote);
    }
  }
  let cat, refreshed = 0;
  async function refreshCatalog() {
    if (!cat || Date.now()-refreshed >= 60000) {
      cat = await catalog(api);
      refreshed = Date.now();
    }
  }
  async function freshFor(event) {
    await refreshCatalog();
    const c = cat.data.collections.find(c => c.id === event.signal.collectionId);
    if (!c) return null;
    return recheck(api,event.signal,cfg,feeFor(c,cat.fee));
  }
  async function manual(id) {
    const e = recent.get(id);
    if (!e || Date.now()-e.at > 86400000) return {text:'Такого сигнала нет в журнале за последние сутки.'};
    const fresh = await freshFor(e);
    const collectionId=e.signal.collectionId;
    if (!fresh) return {collectionId,text:'Связка ' + id + ' больше не подтверждается. Лот или заявка исчезли, либо условия изменились.'};
    return {collectionId,text:'Повторная проверка ' + new Date().toLocaleTimeString('ru-RU') + '\n' + signalText(fresh,cat.rates) +
      '\nЛот: ' + giftLink(fresh) + '\n' + quickSalePath};
  }
  if (mode === 'check') { console.log((await manual(code)).text); return; }
  const bot = mode === 'watch' ? await personalBot(process.env.GIFT_TELEGRAM_TOKEN,dir) : null;
  let running = true;
  process.once('SIGINT',() => { running=false; });
  let lastScan = null;
  const status = () => {
    const latest = lastScan
      ? 'Последняя проверка коллекции ' + lastScan.name + ' была ' + Math.floor((Date.now()-lastScan.at)/1000) + ' с назад.'
      : 'Ожидаю первую завершённую проверку рынка после запуска.';
    const cap = cfg.cap === null ? 'Любая цена покупки.' : 'Лимит покупки '+raw.maxBuyGram+' GRAM.';
    const threshold = cfg.min===0n && cfg.roi===0n ? 'Любой плюс после комиссии.' :
      'Минимальная прибыль '+raw.minProfitGram+' GRAM и доходность '+raw.minReturnPercent+'%.';
    return 'Сканер Portals запущен.\n'+latest+'\n'+cap+' '+threshold+'\n'+external.status();
  };
  async function liveBid(payload) {
    const ids=decodeBid(payload);
    if (!ids) return {text:'Некорректная ссылка на заявку.'};
    await refreshCatalog();
    const c=cat.data.collections.find(c=>c.id===ids[0]);
    if (!c) return {text:'Коллекция недоступна на Portals.'};
    const bid=(await offersFor(api,c.id,cfg)).find(b=>b.id===ids[1]);
    if (!bid) return {collectionId:c.id,text:'Этой заявки больше нет среди доступных. Другие цены смотри в коллекции по кнопке «Офферы».'};
    const labels={models:'Модель',backdrops:'Фон',symbols:'Символ'};
    const terms=Object.entries(bid.scope).filter(([,v])=>v.length).map(([k,v])=>labels[k]+' · '+v.join(' / ')).join('\n');
    const payout=display(netAfterFee(bid.bid,feeFor(c,cat.fee)));
    const tab=terms?'По атрибутам':'По коллекции';
    return {collectionId:c.id,text:'Заявка активна · '+c.name+'\nЦена за подарок · '+quotedPrice(bid.amount,'GRAM',cat.rates)+
      '\nПосле комиссии Portals · '+quotedPrice(payout,'GRAM',cat.rates)+'\nОсталось купить · '+(bid.max_nfts-bid.current_nfts)+' шт.\n'+
      (terms||'Подойдёт любой подарок коллекции.')+'\n\nВ коллекции нажми «Офферы» → «'+tab+'». Сверь цену за подарок.'};
  }
  async function importPost(message) {
    const text=(message.text||'').trim();
    const quote=message.forward_origin ? parseForwardedQuote(message) : await readChatPost(text);
    if (!quote) return 'Для сопоставления нужны публичный пост, цена, подарок и ясное направление покупки или продажи.';
    external.add(quote);
    record('source-post',{quote});
    return 'Добавил объявление в поиск: '+quote.collection+' · '+quote.price+' '+quote.currency+'.';
  }
  function details(code) {
    const e=leadTimes.get(code);
    if (!e || Date.now()-e.at>=86400000) return 'Расчёт старше суток или отсутствует в журнале.';
    return 'Расчёт на момент сигнала\n'+e.text;
  }
  if (bot) void bot.listen(manual,() => running,status,liveBid,importPost,details);
  async function reportLeads(c,result,visit) {
    const quotes=await external.forCollection(c.name);
    const pairs=await crossForCollection({api:c.id?api:null,c,orders:result.bids,fee:feeFor(c,cat.fee),quotes,cfg,rates:cat.rates,
      botName:bot?.username,round:visit});
    for (const match of pairs) {
      const {ask,bid}=match;
      const code=createHash('sha256').update([ask.url,bid.id||bid.url,ask.price,bid.price,match.currency].join('|')).digest('hex').slice(0,20);
      if (Date.now()-(leadTimes.get(code)?.at||0)<600000) continue;
      const text=leadMessage(match,cat.rates);
      if (bot) await bot.send(shortSignal(ask.collection,ask.number,ask,bid,match.room,match.currency,cat.rates,true),
        signalButtons(ask.url,bid.url,'https://t.me/'+bot.username+'?start=details_'+code,bid.source==='Portals'?c.id:null));
      leadTimes.set(code,{at:Date.now(),text});
      record('lead',{code,text,askUrl:ask.url,bidUrl:bid.url,currency:match.currency,room:match.room});
      console.log(text);
    }
    for (const [code,e] of leadTimes) if (Date.now()-e.at>86400000) leadTimes.delete(code);
  }
  const skip = s => [...recent.values()].some(e => Date.now()-e.at < 600000 &&
    ((e.signal.giftId === s.giftId && e.signal.ask === s.ask && e.signal.bid === s.bid) ||
     (e.signal.offerId === s.offerId && e.signal.bid === s.bid && units(e.signal.profit) >= units(s.profit))));
  async function followUp() {
    for (const [id,e] of pending) {
      const age = (Date.now()-e.at)/1000, delay = e.delay ?? cfg.paperCheckSeconds;
      if (age < delay) continue;
      if (age > delay + 120) {
        record('missed',{code:id,elapsedSeconds:Math.round(age)});
      } else {
        const fresh = await freshFor(e);
        const elapsedSeconds = Math.round((Date.now()-e.at)/1000);
        if (elapsedSeconds > delay+120) record('missed',{code:id,elapsedSeconds});
        else record('paper',{code:id,elapsedSeconds,status:compare(e.signal,fresh),signal:fresh});
      }
      pending.delete(id);
    }
    for (const [id,e] of outbox) {
      if (!bot || Date.now()-e.at > 60000) { outbox.delete(id); continue; }
      const checkLink = 'https://t.me/' + bot.username + '?start=check_' + id;
      try {
        const s=e.signal;
        const ask={source:'Portals',currency:'GRAM',price:s.ask};
        const bid={source:'Portals',currency:'GRAM',price:s.bid};
        await bot.send(shortSignal(s.name||'Подарок',s.number,ask,bid,s.profit,'GRAM',e.rates ?? cat.rates),
          signalButtons(giftLink(s),bidLink(s.collectionId,s.offerId,bot.username),checkLink,s.collectionId));
        record('sent',{code:id}); outbox.delete(id);
      } catch (err) { console.error('Уведомление пока не доставлено. ' + err.message); break; }
    }
    for (const [id,e] of recent) if (Date.now()-e.at > 86400000) recent.delete(id);
  }
  console.log(demo ? 'ДЕМО · учебные цены, без сети и записи в журнал.' :
    'Portals · только чтение · ' + (bot ? 'терминал и личный Telegram' : 'терминал') + '. Для остановки нажми Ctrl+C.');
  let round = 0;
  const visits = new Map();
  try {
    do {
      try {
        await refreshCatalog();
        if (!demo) await external.refresh(new Set(cat.data.collections.map(c=>collectionKey(c.name))));
        let chosen = collectionsForScan(cat.data,cfg,visits);
        if (!demo && !cfg.collections.length && external.pendingNames.size) {
          const byName=new Map(cat.data.collections.map(c=>[collectionKey(c.name),c]));
          const urgent=[...external.pendingNames].map(([key,name])=>byName.get(key) || {name});
          chosen=[...new Map([...urgent,...chosen].map(c=>[collectionKey(c.name),c])).values()].slice(0,cfg.autoCollectionCount);
        }
        if (!chosen.length) throw Error('Portals не вернул доступных коллекций с заявками.');
        for (const c of chosen) {
          if (!running) break;
          external.pendingNames.delete(collectionKey(c.name));
          if (mode === 'watch') await followUp();
          if (!c.id) {
            try { await reportLeads(c,{bids:[]},0); }
            catch (err) { console.error(c.name+' · ошибка поиска внешних предложений: '+err.message); }
            continue;
          }
          let result;
          const visit = visits.get(c.id) ?? {scans:0};
          visit.round = round;
          visits.set(c.id,visit);
          try {
            result = await inspect(api,c,cfg,feeFor(c,cat.fee),visit.scans,skip);
            lastScan = {name:c.name,at:Date.now()};
            visit.scans++;
          }
          catch (err) {
            if (mode !== 'watch' || err.fatal) throw err;
            console.error(c.name + ' · данные не проверены: ' + err.message);
            continue;
          }
          console.log(new Date().toLocaleTimeString('ru-RU') + ' · ' + c.name + ': заявок ' + result.offers +
            ', поисков по условиям ' + result.scopes + ', новых сигналов ' + Number(!!result.signal));
          const s = result.signal;
          if (s) {
            console.log(signalText(s,cat.rates));
            if (!demo) {
              const code = signalId(s);
              const e = record('signal',{code,signal:s,rates:cat.rates,delay:cfg.paperCheckSeconds,notify:!!bot});
              recent.set(code,e); pending.set(code,e);
              console.log('Лот: ' + giftLink(s) + '\nПродажа: ' + marketLink + ' → Мои подарки → Quick Sale. Проверка: .\\start.cmd check ' + code);
              if (bot) outbox.set(code,e);
              if (mode === 'watch') await followUp();
            }
          }
          if (!demo) {
            try { await reportLeads(c,result,visit.scans-1); }
            catch (err) { console.error(c.name+' · внешние предложения не проверены: '+err.message); }
          }
        }
        round++;
      } catch (e) {
        if (mode !== 'watch' || e.fatal) throw e;
        console.error('Сканирование прервано: ' + e.message + ' Повтор после паузы.');
      }
      if (mode === 'watch' && running) await sleep(cfg.pauseBetweenCyclesSeconds*1000);
    } while (mode === 'watch' && running);
  } finally { running=false; }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
