import {createHash} from 'node:crypto';
import {readFileSync, existsSync, mkdirSync, appendFileSync, createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {collectionsForScan, settings, crossSettings, units, rubleSummary, shortSignal, quotedPrice, netAfterFee, display, meetsRubleFloor} from './market.mjs';
import {catalog, portals, feeFor, inspect, recheck, sleep, offersFor} from './portals.mjs';
import {crossForCollection,decodeBid,leadMessage,collectionKey} from './cross-market.mjs';
import {externalSources} from './external-sources.mjs';
import {parseForwardedQuote,readChatPost} from './chat-feed.mjs';
import {demoApi} from './demo.mjs';
import {pair, personalBot, signalButtons} from './telegram.mjs';
import {spreadStats} from './stats.mjs';
import {eventGiftKey, giftNotifications} from './gift-history.mjs';
import {scanControl,watchRestart} from './scan-control.mjs';
import {activeTime} from './uptime.mjs';
import {loadPortalsTrading,readPortalsTradingConfig} from './portals-trading.mjs';
import {getgemsRouteMonitor} from './getgems-route.mjs';
import {portfolioPage,portfolioView} from './portfolio.mjs';
import {runRouteSimulation} from './route-simulation.mjs';
import {collectScanReport,scanReportLines} from './scan-report.mjs';
import {createMiniAppServer,pairedOwner,readTmaConfig} from './tma-server.mjs';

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
  console.log(scanReportLines(await collectScanReport(history())).join('\n'));
}
async function listenMiniApp({demo=false,port,api,getRates=()=>undefined}) {
  const token = demo ? null : process.env.GIFT_TELEGRAM_TOKEN;
  const ownerId = demo ? null : pairedOwner(dir,token);
  const server = createMiniAppServer({token,ownerId,demo,loadOverview:async()=>{
    const rates=getRates();
    const [portfolio, observation, signals] = await Promise.all([
      portfolioView(dir,history(),{api,rates}),
      collectScanReport(history()),
      spreadStats(history(),rates),
    ]);
    return {portfolio:portfolio.dashboard,observation,signals};
  }});
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(port,'127.0.0.1',resolve);
  });
  console.log((demo?'Демо Mini App':'Сервер Mini App')+' · http://127.0.0.1:'+port+'/');
  return server;
}

async function miniApp(demo) {
  const port = demo ? 8788 : readTmaConfig(dir).port;
  const api = !demo && process.env.GIFT_PORTALS_KEY ? portals(process.env.GIFT_PORTALS_KEY) : null;
  const server = await listenMiniApp({demo,port,api});
  process.once('SIGINT',()=>server.close());
}

function compare(old, fresh) {
  if (!fresh) return 'gone';
  return old.ask === fresh.ask && old.bid === fresh.bid && old.profit === fresh.profit ? 'same' : 'changed';
}
async function main() {
  const [mode = 'demo', code] = process.argv.slice(2);
  if (mode === 'tma' || mode === 'tma-demo') return miniApp(mode === 'tma-demo');
  if (mode === 'report') return report();
  if (mode === 'route-demo') return runRouteSimulation();
  if (mode === 'portfolio') {
    const api = process.env.GIFT_PORTALS_KEY ? portals(process.env.GIFT_PORTALS_KEY) : null;
    const view = await portfolioView(dir,history(),{api});
    console.log(view.summary+'\n\n'+(view.rows.join('\n')||'Покупок и продаж за сегодня пока нет.'));
    return;
  }
  if (mode === 'telegram') return pair(process.env.GIFT_TELEGRAM_TOKEN,dir);
  if (!['demo','once','watch','check'].includes(mode)) throw Error('Команды: demo, once, watch, check КОД, report, portfolio, route-demo, tma, tma-demo.');
  const demo = mode === 'demo';
  // The example stays reproducible after the operator customises the real filters.
  const readConfig=()=>readFileSync(join(root,'settings.json'),'utf8').replace(/^\uFEFF/,'');
  let configText=readConfig(),raw=JSON.parse(configText);
  let cfg = settings(demo ? {...raw, collections:[], maxBuyGram:null, minProfitGram:'0',minProfitRub:'0',minReturnPercent:'0',extraCostGram:'0'} : raw);
  function refreshSettings() {
    if(mode!=='watch')return;
    const text=readConfig();
    if(text===configText)return;
    const next=JSON.parse(text);
    cfg=settings(next);
    raw=next;
    configText=text;
    console.log('Минимум в ₽ · Portals '+display(cfg.minRub)+' · внешние связки '+display(crossSettings(cfg).minRub));
  }
  const api = demo ? demoApi : portals(process.env.GIFT_PORTALS_KEY);
  const tradeConfig = mode === 'watch' ? readPortalsTradingConfig(dir) : null;
  const routeMonitor = mode === 'watch' && tradeConfig?.enabled !== true ? getgemsRouteMonitor(record,tradeConfig) : null;
  const recent = new Map(), pending = new Map(), outbox = new Map(), leadTimes = new Map();
  const notices = giftNotifications(record);
  const external = externalSources();
  if (!demo) {
    for await (const e of history()) {
      if (mode === 'watch') notices.restore(e);
      routeMonitor?.restore(e);
      if (Date.now()-e.at > 86400000) continue;
      if (e.type === 'signal') { recent.set(e.code,e); pending.set(e.code,e); if (e.notify) outbox.set(e.code,e); }
      if (e.type === 'paper' || e.type === 'missed') pending.delete(e.code);
      if (e.type === 'sent') outbox.delete(e.code);
      if (e.type === 'lead') leadTimes.set(e.code,{at:e.at,text:e.text});
      if (e.type === 'source-post' && e.quote) external.add(e.quote);
    }
  }
  let cat, refreshed = 0;
  const guardedApi=allowed=>(...args)=>allowed()?api(...args):Promise.reject(Object.assign(Error('Поиск остановлен.'),{paused:true}));
  async function refreshCatalog(allowed=()=>true) {
    if (!cat || Date.now()-refreshed >= 60000) {
      cat = await catalog(guardedApi(allowed));
      refreshed = Date.now();
    }
  }
  async function freshFor(event,allowed=()=>true) {
    await refreshCatalog(allowed);
    const c = cat.data.collections.find(c => c.id === event.signal.collectionId);
    if (!c) return null;
    return recheck(guardedApi(allowed),event.signal,cfg,feeFor(c,cat.fee),cat.rates);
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
  let tma=null;
  if (mode === 'watch') {
    try { tma=readTmaConfig(dir); }
    catch(error) { console.error(error.message); }
  }
  const bot = mode === 'watch' ? await personalBot(process.env.GIFT_TELEGRAM_TOKEN,dir,{appUrl:tma?.publicUrl}) : null;
  let tmaListener;
  const trader = mode === 'watch' ? loadPortalsTrading(dir,api,record,{
    config:tradeConfig,
    notifyWaiting:bot ? (gift,c)=>bot.sendOwner(
      c.name+' #'+gift.number+' ждёт покупателя. Куплен за '+gift.ask+' GRAM. Сейчас подходящего оффера нет. Бот продолжит искать покупателя.',
      signalButtons(giftLink(gift),{collectionId:c.id})) : undefined,
  }) : null;
  let running = true;
  const scanning=mode==='watch'?scanControl(dir):{enabled:true,revision:0};
  const uptime=mode==='watch'?activeTime(dir,scanning.enabled):null;
  let updating=false;
  let inFlightAlert=Promise.resolve(), lastScanError='';
  const sendNotice=(key,text,buttons,allowed)=>{
    const job=inFlightAlert.then(()=>allowed()?notices.send(key,()=>bot.send(text,buttons)):false);
    inFlightAlert=job.catch(()=>{});
    return job;
  };
  const controls={
    async start(){refreshSettings();scanning.set(true);uptime.set(true);lastScanError='';console.log('Управление · поиск запущен.');},
    async stop(){scanning.set(false);uptime.set(false);external.pause();await inFlightAlert;console.log('Управление · поиск остановлен; Telegram остаётся на связи.');},
  };
  process.once('SIGINT',() => { running=false; });
  let lastScan = null;
  const status = () => {
    const latest = lastScan
      ? 'Последняя проверка коллекции ' + lastScan.name + ' была ' + Math.floor((Date.now()-lastScan.at)/1000) + ' с назад.'
      : 'Ожидаю первую завершённую проверку рынка после запуска.';
    const cap = cfg.cap === null ? 'Любая цена покупки.' : 'Лимит покупки '+raw.maxBuyGram+' GRAM.';
    const threshold = cfg.minRub>0n ? 'Минимальный расчётный результат после учтённых расходов — '+display(cfg.minRub)+' ₽. Сделки ниже порога пропускаю.' :
      cfg.min===0n && cfg.roi===0n ? 'Любой плюс после комиссии.' :
      'Минимальная прибыль '+raw.minProfitGram+' GRAM и доходность '+raw.minReturnPercent+'%.';
    return (scanning.enabled?'Сканер Portals запущен.':'Поиск остановлен. Обработчик Telegram на связи.')+'\n'+latest+
      (lastScanError?'\nПоследняя ошибка: '+lastScanError:'')+'\n'+cap+' Внутри Portals · '+threshold+
      (cfg.minLead>cfg.minRub?'\nОстаток до переноса и других сборов — от '+display(cfg.minLead)+' ₽.':'')+
      (trader?'\nQuick Sale · открытых сделок '+trader.openCount+'.':'')+'\n'+external.status();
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
  if (bot) void bot.listen(manual,() => running,status,liveBid,importPost,details,
    () => spreadStats(history(),cat?.rates,Date.now(),uptime.duration),controls,
    async page=>portfolioPage(await portfolioView(dir,history(),{
      api,rates:cat && Date.now()-cat.rates.asOf<60000 ? cat.rates : undefined,
    }),page));
  const seenAsk=ask=>notices.has(eventGiftKey({type:'lead',collection:ask.collection,number:ask.number,askUrl:ask.url}));
  async function reportLeads(c,result,visit,allowed) {
    if(!allowed())return;
    const quotes=result.quotes ?? await external.forCollection(c.name);
    if(!allowed())return;
    const rates=cat.rates;
    const pairs=await crossForCollection({api:c.id?guardedApi(allowed):null,c,orders:result.bids,fee:feeFor(c,cat.fee),quotes,cfg:crossSettings(cfg),rates,
      botName:bot?.username,round:visit,currentFeed:external.checker(),recentLots:result.recentLots,
      seenAsk});
    for (const match of pairs) {
      if(!allowed())return;
      routeMonitor?.track(c,match,crossSettings(cfg),rates);
      const {ask,bid}=match;
      const code=createHash('sha256').update([ask.url,bid.feed==='swift'?bid.venue+'/'+bid.id:bid.id||bid.url,ask.price,bid.price,match.currency].join('|')).digest('hex').slice(0,20);
      if (Date.now()-(leadTimes.get(code)?.at||0)<600000) continue;
      const text=leadMessage(match,rates);
      leadTimes.set(code,{at:Date.now(),text});
      const event=record('lead',{code,text,askUrl:ask.url,bidUrl:bid.url,collection:ask.collection,number:ask.number,
        askSource:ask.source,bidSource:bid.source,
        currency:match.currency,room:match.room,rates,notify:!!bot});
      if (bot) {
        try {
          await sendNotice(eventGiftKey(event),
            shortSignal(ask.collection,ask.number,ask,bid,match.room,match.currency,rates,true),
            signalButtons(ask.url,{buyerUrl:bid.url,buyerLabel:bid.button,collectionId:bid.source==='Portals'?c.id:null}),allowed);
        } catch (err) { console.error('Уведомление о внешней связке: '+err.message); }
      }
      console.log(text);
    }
    for (const [code,e] of leadTimes) if (Date.now()-e.at>86400000) leadTimes.delete(code);
  }
  const skip = s => [...recent.values()].some(e => Date.now()-e.at < 600000 &&
    ((e.signal.giftId === s.giftId && e.signal.ask === s.ask && e.signal.bid === s.bid) ||
     (e.signal.offerId === s.offerId && e.signal.bid === s.bid && units(e.signal.profit) >= units(s.profit)
       && !notices.has(e.giftKey || eventGiftKey(e)))));
  async function followUp(allowed) {
    for (const [id,e] of pending) {
      if(!allowed())return;
      const age = (Date.now()-e.at)/1000, delay = e.delay ?? cfg.paperCheckSeconds;
      if (age < delay) continue;
      if (age > delay + 120) {
        record('missed',{code:id,elapsedSeconds:Math.round(age)});
      } else {
        const fresh = await freshFor(e,allowed);
        const elapsedSeconds = Math.round((Date.now()-e.at)/1000);
        if (elapsedSeconds > delay+120) record('missed',{code:id,elapsedSeconds});
        else record('paper',{code:id,elapsedSeconds,status:compare(e.signal,fresh),signal:fresh});
      }
      pending.delete(id);
    }
    for (const [id,e] of outbox) {
      if(!allowed())return;
      if (!bot || Date.now()-e.at > 60000) { outbox.delete(id); continue; }
      try {
        const s=e.signal;
        const rates=e.rates ?? cat.rates;
        if(!meetsRubleFloor(s.profit,'GRAM',rates,cfg.minRub)){outbox.delete(id);continue;}
        const ask={source:'Portals',currency:'GRAM',price:s.ask};
        const bid={source:'Portals',currency:'GRAM',price:s.bid};
        const key=e.giftKey || eventGiftKey(e);
        const delivered=await sendNotice(key,
          shortSignal(s.name||'Подарок',s.number,ask,bid,s.profit,'GRAM',rates),
          signalButtons(giftLink(s),{collectionId:s.collectionId}),allowed);
        if (delivered) record('sent',{code:id,giftKey:key});
        outbox.delete(id);
      } catch (err) { console.error('Уведомление пока не доставлено. ' + err.message); break; }
    }
    for (const [id,e] of recent) if (Date.now()-e.at > 86400000) recent.delete(id);
  }
  console.log(demo ? 'ДЕМО · учебные цены, без сети и записи в журнал.' :
    'Portals · ' + (trader ? 'торговля через Quick Sale' : 'только чтение') + ' · ' +
      (bot ? 'терминал и Telegram' : 'терминал') + '. Для остановки нажми Ctrl+C.');
  if(bot)console.log('Минимум в ₽ · Portals '+display(cfg.minRub)+' · внешние связки '+display(crossSettings(cfg).minRub));
  let round = 0;
  const visits = new Map();
  const cancelRestart=mode==='watch'?watchRestart(dir,()=>{
    console.log('Фоновый перезапуск · завершаю текущую проверку.');
    updating=true;
    running=false;
  }):()=>{};
  try {
    if (tma?.publicUrl && bot) {
      try {
        tmaListener=await listenMiniApp({
          port:tma.port,api,getRates:()=>cat && Date.now()-cat.rates.asOf<60000 ? cat.rates : undefined,
        });
      } catch(error) { console.error('Mini App · '+error.message); }
    }
    do {
      if(!scanning.enabled){await sleep(250);continue;}
      const revision=scanning.revision;
      const allowed=()=>running && scanning.enabled && scanning.revision===revision;
      try {
        refreshSettings();
        await refreshCatalog(allowed);
        if(!allowed())continue;
        await trader?.resume(cat,allowed);
        await routeMonitor?.check(id=>offersFor(guardedApi(allowed),id,{...cfg,minOfferSeconds:0}),allowed)
          .catch(error=>{ if (error.fatal) throw error; if (!error.paused) console.error('Getgems → Portals · '+error.message); });
        if(!allowed())continue;
        if (!demo) await external.refresh(new Set(cat.data.collections.map(c=>collectionKey(c.name))));
        if(!allowed())continue;
        let chosen = collectionsForScan(cat.data,cfg,visits);
        if (!demo && !cfg.collections.length && external.pendingNames.size) {
          const byName=new Map(cat.data.collections.map(c=>[collectionKey(c.name),c]));
          const urgent=[...external.pendingNames].map(([key,name])=>byName.get(key) || {name});
          const priority=cfg.autoCollectionCount===1 ? round%2 : cfg.autoCollectionCount-1;
          chosen=[...new Map([...urgent.slice(0,priority),...chosen,...urgent].map(c=>[collectionKey(c.name),c])).values()].slice(0,cfg.autoCollectionCount);
        }
        if (!chosen.length) throw Error('Portals не вернул доступных коллекций с заявками.');
        for (const c of chosen) {
          if (!allowed()) break;
          external.pendingNames.delete(collectionKey(c.name));
          if (mode === 'watch') {
            await followUp(allowed);
            if(allowed() && !cfg.collections.length){
              const hit=external.candidate(crossSettings(cfg),cat.rates,seenAsk);
              if(hit)try {await reportLeads(hit.c,hit,0,allowed);}
              catch(err){console.error('Лента see.tg · проверка заявки: '+err.message);}
            }
          }
          if(!allowed())break;
          if (!c.id) {
            try { await reportLeads(c,{bids:[]},0,allowed); }
            catch (err) { console.error(c.name+' · ошибка поиска внешних предложений: '+err.message); }
            continue;
          }
          let result;
          const visit = visits.get(c.id) ?? {scans:0};
          visit.round = round;
          visits.set(c.id,visit);
          try {
            result = await inspect(guardedApi(allowed),c,cfg,feeFor(c,cat.fee),visit.scans,trader ? ()=>false : skip,cat.rates,
              signal=>notices.has(eventGiftKey({type:'signal',collection:c.name,signal})));
            if(!allowed())break;
            lastScan = {name:c.name,at:Date.now()};
            lastScanError='';
            visit.scans++;
          }
          catch (err) {
            if(!allowed())break;
            if (mode !== 'watch' || err.fatal) throw err;
            console.error(c.name + ' · данные не проверены: ' + err.message);
            continue;
          }
          console.log(new Date().toLocaleTimeString('ru-RU') + ' · ' + c.name + ': заявок ' + result.offers +
            ', поисков по условиям ' + result.scopes + ', новых сигналов ' + Number(!!result.signal));
          const s = result.signal;
          let bought=false;
          if (s && trader && allowed()) {
            try { bought=await trader.trade(s,cat,cfg,allowed); }
            catch(error) {
              if (error.fatal) throw error;
              console.error('Quick Sale · '+error.message);
            }
          }
          if (!allowed()) break;
          if (s && !bought && !skip(s)) {
            console.log(signalText(s,cat.rates));
            if (!demo) {
              const code = signalId(s);
              const giftKey=eventGiftKey({type:'signal',collection:c.name,signal:s});
              const e = record('signal',{code,signal:s,collection:c.name,giftKey,rates:cat.rates,delay:cfg.paperCheckSeconds,notify:!!bot});
              recent.set(code,e); pending.set(code,e);
              console.log('Лот: ' + giftLink(s) + '\nПродажа: ' + marketLink + ' → Мои подарки → Quick Sale. Проверка: .\\start.cmd check ' + code);
              if (bot) outbox.set(code,e);
              if (mode === 'watch') await followUp(allowed);
            }
          }
          if (!demo) {
            external.remember(c,result.bids,feeFor(c,cat.fee));
            try { await reportLeads(c,result,visit.scans-1,allowed); }
            catch (err) { console.error(c.name+' · внешние предложения не проверены: '+err.message); }
          }
        }
        round++;
      } catch (e) {
        if(!allowed())continue;
        if (mode !== 'watch') throw e;
        lastScanError=e.message;
        if(e.fatal) await controls.stop();
        console.error('Сканирование прервано: ' + e.message + ' Повтор после паузы.');
      }
      if (mode === 'watch' && allowed()) await sleep(cfg.pauseBetweenCyclesSeconds*1000);
    } while (mode === 'watch' && running);
  } finally { running=false;tmaListener?.close();cancelRestart();uptime?.close(updating);external.close(); }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });

