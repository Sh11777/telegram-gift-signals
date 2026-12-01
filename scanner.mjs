import {createHash} from 'node:crypto';
import {readFileSync, existsSync, mkdirSync, appendFileSync, createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {collectionsForScan, settings, units} from './market.mjs';
import {catalog, portals, feeFor, inspect, recheck, sleep} from './portals.mjs';
import {demoApi} from './demo.mjs';
import {pair, personalBot} from './telegram.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const dir = process.env.GIFT_DATA_DIR || join(root,'data');
const log = join(dir,'events.jsonl');
const signalId = s => createHash('sha256').update([s.giftId,s.offerId,s.ask,s.bid].join('/')).digest('hex').slice(0,12);
const signalText = s => [
  (s.name || 'Подарок') + ' #' + s.number + ' · Portals',
  'Модель / фон / символ: ' + ['model','backdrop','symbol'].map(k => s.traits[k] || '—').join(' / '),
  'Купить: ' + s.ask + ' GRAM · заявка покупателя: ' + s.bid + ' GRAM',
  'Комиссия: ' + s.fee + ' · прочие расходы: ' + s.extra + ' · расчётный плюс: ' + s.profit + ' GRAM',
  'В заявке осталось: ' + s.remaining + ' шт. · срок: ' + (s.expires || 'бессрочно'),
  s.backupBid ? 'Следующая подходящая заявка: ' + s.backupBid + ' GRAM (результат ' + s.backupProfit + ').' : 'Другую подходящую заявку не нашли.',
  'ID заявки: ' + s.offerId
].join('\n');
const giftLink = s => 'https://t.me/portals/market?startapp=gift_' + s.giftId;
const marketLink = 'https://t.me/portals/market';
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
  let hits = 0, checks = 0, same = 0, changed = 0, gone = 0, delayed = 0;
  for await (const e of history()) {
    if (e.type === 'signal') hits++;
    if (e.type === 'missed') delayed++;
    if (e.type !== 'paper') continue;
    checks++;
    if (e.status === 'same') same++;
    else if (e.status === 'changed') changed++;
    else gone++;
  }
  console.log('Сигналов: ' + hits + '. Повторных наблюдений: ' + checks + '.');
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
  const cfg = settings(demo ? {...raw, collections:[], maxBuyGram:'25', minProfitGram:'0.50',minReturnPercent:'2',extraCostGram:'0'} : raw);
  const api = demo ? demoApi : portals(process.env.GIFT_PORTALS_KEY);
  const recent = new Map(), pending = new Map(), outbox = new Map();
  if (!demo) {
    for await (const e of history()) {
      if (Date.now()-e.at > 86400000) continue;
      if (e.type === 'signal') { recent.set(e.code,e); pending.set(e.code,e); if (e.notify) outbox.set(e.code,e); }
      if (e.type === 'paper' || e.type === 'missed') pending.delete(e.code);
      if (e.type === 'sent') outbox.delete(e.code);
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
    if (!e || Date.now()-e.at > 86400000) return 'Такого сигнала нет в журнале за последние сутки.';
    const fresh = await freshFor(e);
    if (!fresh) return 'Связка ' + id + ' больше не подтверждается. Лот или заявка исчезли, либо условия изменились.';
    return 'Повторная проверка ' + new Date().toLocaleTimeString('ru-RU') + '\n' + signalText(fresh) +
      '\nЛот: ' + giftLink(fresh) + '\nПродажа вручную: ' + marketLink + ' → Мои подарки → Quick Sale. Сверь цену.';
  }
  if (mode === 'check') { console.log(await manual(code)); return; }
  const bot = mode === 'watch' ? await personalBot(process.env.GIFT_TELEGRAM_TOKEN,dir) : null;
  let running = true;
  process.once('SIGINT',() => { running=false; });
  let lastScan = null;
  const status = () => {
    const latest = lastScan
      ? 'Последняя проверка коллекции ' + lastScan.name + ' была ' + Math.floor((Date.now()-lastScan.at)/1000) + ' с назад.'
      : 'Ожидаю первую завершённую проверку рынка после запуска.';
    return 'Сканер Portals запущен.\n' + latest + '\nЛимит покупки ' + raw.maxBuyGram +
      ' GRAM. Минимальная прибыль ' + raw.minProfitGram + ' GRAM и доходность ' + raw.minReturnPercent + '%.';
  };
  if (bot) void bot.listen(manual,() => running,status);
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
        await bot.send(signalText(e.signal) + '\nСнимок: ' + new Date(e.at).toISOString(),[
          [{text:'Открыть лот',url:giftLink(e.signal)},{text:'Проверить заявку',url:checkLink}],
          [{text:'Открыть Portals для продажи',url:marketLink}]]);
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
        const chosen = collectionsForScan(cat.data,cfg,visits);
        if (!chosen.length) throw Error('Portals не вернул доступных коллекций с заявками.');
        for (const c of chosen) {
          if (!running) break;
          if (mode === 'watch') await followUp();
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
          if (!s) continue;
          console.log(signalText(s));
          if (demo) continue;
          const code = signalId(s);
          const e = record('signal',{code,signal:s,delay:cfg.paperCheckSeconds,notify:!!bot});
          recent.set(code,e); pending.set(code,e);
          console.log('Лот: ' + giftLink(s) + '\nПродажа: ' + marketLink + ' → Мои подарки → Quick Sale. Проверка: .\\start.cmd check ' + code);
          if (bot) outbox.set(code,e);
          if (mode === 'watch') await followUp();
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
