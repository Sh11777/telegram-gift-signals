import {display, units, ratePerGram} from './market.mjs';
import {eventGiftKey} from './gift-history.mjs';

const hour = 3600000;
const one = units('1');
const local = n => display(n).replace('.', ',');
const grouped = new Intl.NumberFormat('ru-RU', {useGrouping:true});

function sourceOf(e,side) {
  if(e.type==='signal')return 'Portals';
  const pattern=side==='ask'?/^Купить · (.+?) · \d/m:/^(?:Заявка на покупку|Продать) · (.+?) · \d/m;
  const stored=e[side+'Source'];
  const value=typeof stored==='string' && stored.trim()?stored.trim():pattern.exec(e.text||'')?.[1];
  if(!value || value.length>80 || /[\r\n]/.test(value))return 'Неизвестно';
  if(value==='Bubble · Bubble')return 'Bubble';
  if(value.startsWith('Bubble · ')){
    const market=value.slice('Bubble · '.length);
    return ({'Telegram market':'Telegram',telegram_onchain:'Telegram в TON','On-chain (TON)':'Блокчейн TON'}[market]??market)+' через Bubble';
  }
  return value==='Рынок Telegram'?'Telegram':value;
}

function breakdown(periods,side) {
  const counts=new Map();
  periods.forEach((gifts,i)=>{
    for(const row of gifts.values()){
      const name=row[side];
      if(!counts.has(name))counts.set(name,[0,0,0]);
      counts.get(name)[i]++;
    }
  });
  const sorted=[...counts].sort(([a,x],[b,y])=>y[2]-x[2] || a.localeCompare(b,'ru'));
  const lines=[],rest=periods.map(p=>p.size);
  for(const [name,values] of sorted){
    const label=name+' · '+values.join('/');
    if(lines.join('\n').length+label.length>1550)break;
    lines.push(label);
    values.forEach((v,i)=>rest[i]-=v);
  }
  if(rest.some(Boolean))lines.push('Остальные · '+rest.join('/'));
  return lines.join('\n');
}

function spreadOf(e) {
  let value, currency;
  let rubRate = ratePerGram('RUB', e.rates);
  if (e.type === 'signal' && e.signal) {
    value = e.signal.profit;
    currency = 'TON';
  } else if (e.type === 'lead') {
    ({room:value, currency} = e);
    if (!rubRate) {
      const rate = /^Курс Portals[^\n]*?1 GRAM ≈ (\d+(?:[.,]\d{1,9})?) ₽/m.exec(e.text || '');
      if (rate) rubRate = units(rate[1].replace(',', '.'));
    }
  } else return null;
  const key = eventGiftKey(e);
  if (!key || !currency || !/^\d+(?:\.\d{1,9})?$/.test(String(value))) return null;
  const amount = units(value);
  return amount > 0n ? {key, amount, currency, rubRate, at:e.at,ask:sourceOf(e,'ask'),bid:sourceOf(e,'bid')} : null;
}

function rememberFirst(gifts, spread) {
  const prior = gifts.get(spread.key);
  if (!prior || spread.at < prior.at) gifts.set(spread.key, spread);
}

function totalLine(title, gifts, fallbackRate) {
  let ton = 0n, rubNumerator = 0n, missingRub = false, usedFallback = false;
  const other = new Map();
  for (const {currency, amount, rubRate} of gifts.values()) {
    if (currency !== 'TON' && currency !== 'GRAM') {
      // A raw spread in another currency has no TON conversion in the signal.
      other.set(currency, (other.get(currency) || 0n) + amount);
      continue;
    }
    ton += amount;
    if (rubRate) rubNumerator += amount * rubRate;
    else if (fallbackRate) { rubNumerator += amount * fallbackRate; usedFallback = true; }
    else missingRub = true;
  }
  const cents = (rubNumerator * 100n + one * one / 2n) / (one * one);
  const rub = missingRub ? 'курс ₽ недоступен' : '≈ ' + grouped.format(cents / 100n) + ',' + String(cents % 100n).padStart(2,'0') + ' ₽';
  const rest = [...other].map(([currency, value]) => ' + ' + local(value) + ' ' + currency).join('');
  const text=title + ' · ' + local(ton) + ' TON (' + rub + ')' + rest + ' · сигналов ' + gifts.size;
  return {text,usedFallback};
}

const timeMSK=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const dateMSK=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit'});
function windowLabel(hours,now){
  const start=now-hours*hour;
  const stamp=t=>(dateMSK.format(start)===dateMSK.format(now)?'':dateMSK.format(t)+' ')+timeMSK.format(t);
  return hours+' ч · '+stamp(start)+'–'+stamp(now);
}

function historyPeriod(start, now, duration) {
  if (!Number.isFinite(start)) return 'Сигналов пока нет.';
  const date = new Intl.DateTimeFormat('ru-RU', {
    timeZone:'Europe/Moscow', day:'2-digit', month:'2-digit', year:'numeric',
    hour:'2-digit', minute:'2-digit', hourCycle:'h23'
  }).format(start);
  if(!duration)return 'С '+date+' МСК · время работы неизвестно';
  const {ms,estimated}=duration(start,now);
  const minutes = Math.floor(ms/60000);
  const parts = [Math.floor(minutes/1440)+' дн.', Math.floor(minutes/60)%24+' ч', minutes%60+' мин'];
  return 'С '+date+' МСК · в работе '+(estimated?'≈ ':'')+(parts.filter(p=>!p.startsWith('0 ')).join(' ') || 'меньше минуты');
}

export async function spreadStats(history, rates = {}, now = Date.now(),duration) {
  const all = new Map(), recent = new Map(), daily = new Map();
  let firstAt = Infinity;
  let lastRub = 0n, lastRateAt = -Infinity;
  for await (const event of history) {
    if (!Number.isFinite(event.at) || event.at > now) continue;
    const spread = spreadOf(event);
    if (!spread) continue;
    if (spread.rubRate && spread.at >= lastRateAt) {
      lastRub = spread.rubRate;
      lastRateAt = spread.at;
    }
    rememberFirst(all, spread);
    firstAt = Math.min(firstAt, spread.at);
    if (spread.at > now - 24*hour) rememberFirst(daily, spread);
    if (spread.at > now - hour) rememberFirst(recent, spread);
  }
  const fallbackRate = ratePerGram('RUB', rates) || lastRub;
  const hourLine = totalLine(windowLabel(1,now), recent, fallbackRate);
  const dayLine = totalLine(windowLabel(24,now), daily, fallbackRate);
  const allLine = totalLine('За всё время', all, fallbackRate);
  const lines=['📊 Статистика · МСК · до сборов за перенос',hourLine.text,dayLine.text,allLine.text,historyPeriod(firstAt,now,duration)];
  if(all.size){
    const periods=[recent,daily,all];
    lines.push('','Покупка · час/сутки/всё время',breakdown(periods,'ask'),
      '','Продажа · час/сутки/всё время',breakdown(periods,'bid'));
  }
  if(hourLine.usedFallback || dayLine.usedFallback || allLine.usedFallback)lines.push('Если курса нет, взят последний курс.');
  return lines.join('\n');
}
