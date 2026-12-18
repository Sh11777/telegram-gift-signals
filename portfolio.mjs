import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {display,ratePerGram,units} from './market.mjs';

const usdtMaster = '0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe';
const dayMsk = new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short'});
const timeMsk = new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const rubles = new Intl.NumberFormat('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2});
const one = units('1');
const decimal = value => /^\d+(?:\.\d{1,9})?$/.test(String(value)) ? units(value) : null;
const signed = value => /^-\d+(?:\.\d{1,9})?$/.test(String(value)) ? -units(String(value).slice(1)) : decimal(value);
const name = (value,fallback) => String(value ?? fallback).replace(/[\r\n\t]/g,' ').slice(0,100);

function readJson(dir,file,fallback) {
  try { return JSON.parse(readFileSync(join(dir,file),'utf8').replace(/^\uFEFF/,'')); }
  catch(error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

function crc16(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++)
      crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xffff;
  }
  return crc;
}

export function tonAddress(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (/^(?:0|-1):[0-9a-f]{64}$/i.test(raw)) return raw.toLowerCase();
  if (!/^[\w+/\-]{48}$/.test(raw)) return null;
  const bytes = Buffer.from(raw,'base64');
  if (bytes.length !== 36 || ![0x11,0x51].includes(bytes[0]) ||
      ![0,255].includes(bytes[1]) || crc16(bytes.subarray(0,34)) !== bytes.readUInt16BE(34)) return null;
  return bytes.readInt8(1)+':'+bytes.subarray(2,34).toString('hex');
}

function nano(value) {
  if ((typeof value === 'number' && Number.isSafeInteger(value) && value>=0) ||
      (typeof value === 'string' && /^\d+$/.test(value))) return BigInt(value);
  return null;
}

async function tonWallets(addresses, request) {
  const rows = new Map();
  if (!addresses.length) return rows;
  const read = async (path,params)=>{
    try {
      const url = new URL('https://toncenter.com/api/v3/'+path);
      url.search = new URLSearchParams(params);
      const response = await request(url,{redirect:'error',signal:AbortSignal.timeout(6000)});
      return response.ok ? await response.json() : null;
    } catch { return null; }
  };
  const accounts = await read('accountStates',[['include_boc','false'],...addresses.map(address=>['address',address])]);
  // TON Center allows one request per second without an API key.
  await wait(1100);
  const tokens = await read('jetton/wallets',[['jetton_address',usdtMaster],...addresses.map(address=>['owner_address',address])]);
  for (const address of addresses) {
    const account = Array.isArray(accounts?.accounts) ?
      accounts.accounts.find(row=>tonAddress(row?.address)===address) : null;
    const gram = nano(account?.balance);
    let usdt = null;
    if (Array.isArray(tokens?.jetton_wallets)) {
      const token = tokens.jetton_wallets.find(row=>tonAddress(row?.owner)===address && tonAddress(row?.jetton)===usdtMaster);
      const balance = token ? nano(token.balance) : 0n;
      if (balance !== null) usdt = balance*1000n;
    }
    rows.set(address,[gram === null ? 'GRAM недоступно' : display(gram)+' GRAM',
      usdt === null ? 'USDT недоступно' : display(usdt)+' USDT'].join(' · '));
  }
  return rows;
}

export async function collectDailyTrades(events, now) {
  const date = dayMsk.format(now), unique = new Set(), rows = [];
  let buys=0, sells=0, spent=0n, received=0n, result=0n, wins=0, losses=0;
  for await (const event of events) {
    const at = event.occurredAt ?? event.at;
    if (event.type !== 'trade' || !Number.isFinite(at) || at<0 || at>now || dayMsk.format(at) !== date) continue;
    const sold = event.status === 'sold';
    const paid = decimal(event.paid), net = decimal(event.net), profit = signed(event.profit);
    if (sold ? net === null || profit === null : event.status !== 'bought' || paid === null) continue;
    const key = event.tradeId ? event.tradeId+'/'+event.status : [event.giftId,event.status,at,event.paid,event.soldFor].join('/');
    if (unique.has(key)) continue;
    unique.add(key);
    const venue = name(event.venue,'Portals');
    const gift = name(event.giftName,event.giftId || 'Подарок')+(Number.isSafeInteger(event.number) ? ' #'+event.number : '');
    const prefix = timeMsk.format(at)+' · '+venue;
    if (sold) {
      sells++; received+=net; result+=profit;
      if (profit>0n) wins++;
      if (profit<0n) losses++;
      const gross = decimal(event.soldFor);
      const grossText = gross !== null ? 'за '+display(gross)+' · ' : '';
      const feeText = gross !== null && gross>=net ? ' · комиссия '+display(gross-net) : '';
      rows.push({at,kind:'sell',time:timeMsk.format(at),venue,gift,amount:display(net),profit:display(profit),
        fee:gross !== null && gross>=net ? display(gross-net) : null,
        text:prefix+' · Продажа '+gift+' · '+grossText+'получено '+display(net)+' GRAM'+feeText+
        ' · результат '+display(profit)+' GRAM'});
    } else {
      buys++; spent+=paid;
      rows.push({at,kind:'buy',time:timeMsk.format(at),venue,gift,amount:display(paid),
        text:prefix+' · Покупка '+gift+' · '+display(paid)+' GRAM'});
    }
  }
  rows.sort((a,b)=>b.at-a.at);
  return {date,buys,sells,spent,received,result,wins,losses,rows:rows.map(row=>row.text),
    trades:rows.map(({text,at,...trade})=>trade)};
}

function positionsView(dir) {
  try {
    const positions = readJson(dir,'portals-positions.json',[]);
    let total = 0n, pending = 0;
    for (const gift of positions) {
      const cost = decimal(gift.cost);
      if (cost === null) throw Error('Сумма позиции недоступна.');
      total+=cost;
      if (gift.phase !== 'owned') pending++;
    }
    return {count:positions.length,capital:display(total),pending,line:
      'Открытые позиции Portals · '+positions.length+' · занято '+display(total)+' GRAM'+
      (pending ? ' · операций на сверке '+pending : '')};
  } catch { return {count:null,capital:null,pending:null,line:'Открытые позиции Portals · данные недоступны'}; }
}

function rubEstimate(value,rates) {
  const rub = ratePerGram('RUB',rates);
  const cents = (value<0n ? -value : value)*rub*100n/(one*one);
  if (rub<=0n || cents>BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return rubles.format(Number(cents)/100*(value<0n?-1:1));
}

export async function portfolioView(dir, events, {api, rates, request=fetch, now=Date.now()}={}) {
  let config, configIssue=false;
  try { config = readJson(dir,'portfolio.json',{}); }
  catch { configIssue=true; }
  const working = tonAddress(config?.workingWallet), profit = tonAddress(config?.profitWallet);
  const shared = working && working === profit;
  const [marketBalance,wallets,stats,marketRates] = await Promise.all([
    api ? api('users/wallets/').then(data=>{
      const free=decimal(data?.balance), frozen=decimal(data?.frozen_funds);
      return free === null || frozen === null ? 'баланс недоступен' :
        'доступно '+display(free)+' GRAM · в резерве '+display(frozen)+' GRAM';
    }).catch(()=> 'баланс недоступен') : 'API не подключён',
    tonWallets([...new Set([working,profit].filter(Boolean))],request),
    collectDailyTrades(events,now),
    rates ?? (api ? api('market/config').then(data=>({RUB:data.rub_course})).catch(()=>({})) : {}),
  ]);
  const balances=[
    {label:'Portals',value:marketBalance,note:'Средства на площадке'},
    {label:'Рабочий TON-кошелёк',value:wallets.get(working) ?? 'укажи публичный адрес',note:'Getgems и Fragment (on-chain)'},
    {label:'Кошелёк прибыли',value:shared ? 'совпадает с рабочим' : wallets.get(profit) ?? 'укажи публичный адрес',note:'Хранение выведенной прибыли'},
    {label:'Bubble',value:'баланс аккаунта не подключён',note:'Средства на площадке'},
  ];
  const positions=positionsView(dir);
  const resultRub=rubEstimate(stats.result,marketRates);
  const alert = configIssue || (config?.workingWallet && !working) || (config?.profitWallet && !profit) ?
    'Проверь адреса и формат файла data/portfolio.json.' : null;
  const lines=['💼 Баланс и сделки',...balances.map(({label,value})=>label+' · '+value),
    'Getgems и Fragment (on-chain) · рабочий кошелёк',positions.line];
  if (alert) lines.push(alert);
  lines.push('','Сделки за '+stats.date+' (МСК)',
    'Куплено '+stats.buys+' · оплачено '+display(stats.spent)+' GRAM',
    'Продано '+stats.sells+' · получено '+display(stats.received)+' GRAM',
    'В плюс '+stats.wins+' · в минус '+stats.losses,
    'Чистый результат закрытых сделок '+display(stats.result)+' GRAM'+(resultRub===null?'':' (≈ '+resultRub+' ₽ по справочному курсу)'),
    'История операций, подтверждённых и записанных ботом.');
  return {summary:lines.join('\n'),rows:stats.rows,dashboard:{date:stats.date,balances,alert,positions,
    result:display(stats.result),resultRub,buys:stats.buys,sells:stats.sells,spent:display(stats.spent),
    received:display(stats.received),wins:stats.wins,losses:stats.losses,trades:stats.trades}};
}

export function portfolioPage(view, requested=1) {
  const pages=[''];
  for (const row of view.rows) {
    const last=pages.length-1;
    if (pages[last].length+row.length+1>2900 && pages[last]) pages.push(row);
    else pages[last]+=(pages[last]?'\n':'')+row;
  }
  const page=Math.min(Math.max(1,requested),pages.length);
  const hint = pages.length>1 ? '\nСтраница '+page+' из '+pages.length+' · /portfolio '+(page<pages.length?page+1:1) : '';
  return (page===1 ? view.summary+'\n\n' : 'Сделки за сегодня\n\n')+
    (pages[page-1] || 'Покупок и продаж за сегодня пока нет.')+hint;
}
