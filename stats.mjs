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

function breakdown(gifts,side) {
  const counts=new Map();
  for(const row of gifts.values())counts.set(row[side],1+(counts.get(row[side])??0));
  const sorted=[...counts].sort(([a,x],[b,y])=>y-x || a.localeCompare(b,'ru'));
  const parts=[];
  let remaining=gifts.size;
  for(const [name,count] of sorted){
    const label=name+' — '+count;
    if(parts.join(', ').length+label.length>480)break;
    parts.push(label);
    remaining-=count;
  }
  if(remaining)parts.push('Остальные — '+remaining);
  return parts.join(', ');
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
  const lines=[title + ' · ' + local(ton) + ' TON (' + rub + ')' + rest + ' · сигналов ' + gifts.size];
  if(gifts.size)lines.push('Покупка · '+breakdown(gifts,'ask'),'Продажа · '+breakdown(gifts,'bid'));
  return {text:lines.join('\n'),usedFallback};
}

function historyPeriod(start, now) {
  if (!Number.isFinite(start)) return 'Сигналов пока нет.';
  const date = new Intl.DateTimeFormat('ru-RU', {
    timeZone:'Europe/Moscow', day:'2-digit', month:'2-digit', year:'numeric',
    hour:'2-digit', minute:'2-digit', hourCycle:'h23'
  }).format(start);
  const minutes = Math.floor((now-start)/60000);
  const parts = [Math.floor(minutes/1440)+' дн.', Math.floor(minutes/60)%24+' ч', minutes%60+' мин'];
  return 'С '+date+' МСК · '+(parts.filter(p=>!p.startsWith('0 ')).join(' ') || 'меньше минуты');
}

export async function spreadStats(history, rates = {}, now = Date.now()) {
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
  const hourLine = totalLine('Последние 60 минут', recent, fallbackRate);
  const dayLine = totalLine('Последние 24 часа', daily, fallbackRate);
  const allLine = totalLine('За всё время', all, fallbackRate);
  const lines = ['📊 Статистика · теоретический заработок','', hourLine.text,'', dayLine.text,'', allLine.text,
    historyPeriod(firstAt, now),
    'Первый сигнал на подарок за период. Дополнительные сборы за перенос могут уменьшить сумму.'];
  if (hourLine.usedFallback || dayLine.usedFallback || allLine.usedFallback) lines.push('Для старых спредов без курса взят последний доступный курс ₽.');
  return lines.join('\n');
}
