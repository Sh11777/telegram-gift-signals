import test from 'node:test';
import assert from 'node:assert/strict';
import {spreadStats} from './stats.mjs';

const now = 8000000;
const hour = 3600000;
test('Оба окна сдвигаются при каждом запросе, в полночь МСК нет сброса',async()=>{
  const end=Date.UTC(2026,11,6,21,15);
  const events=[end-hour,end-hour+30000,end,end-24*hour+30000].map((at,i)=>({
    type:'lead',at,number:i+1,collection:'Gift',room:'1',currency:'TON'
  }));
  const a=await spreadStats(events,{},end);
  assert.ok(a.includes('1 ч · 06.12 23:15–07.12 00:15 · 2 TON'));
  assert.ok(a.includes('24 ч · 06.12 00:15–07.12 00:15 · 4 TON'));
  const b=await spreadStats(events,{},end+60000);
  assert.ok(b.includes('1 ч · 06.12 23:16–07.12 00:16 · 1 TON'));
  assert.ok(b.includes('24 ч · 06.12 00:16–07.12 00:16 · 3 TON'));
  assert.ok(b.includes('За всё время · 4 TON'));
});
test('Источники считаются по первой связке в каждом окне, включая старый формат',async()=>{
  const end=40*hour;
  const row={type:'lead',collection:'Bear',number:1,currency:'GRAM',room:'1',rates:{RUB:'100'}};
  const text=await spreadStats([
    {...row,at:end,askSource:'Fragment',bidSource:'Getgems'},
    {...row,at:end-2*hour,text:'Купить · Bubble · MRKT · 10 GRAM\nЗаявка на покупку · Portals · 11 GRAM'},
    {...row,at:end-25*hour,text:'Купить · Bubble · Bubble · 5 TON\nПродать · Telegram @buyer · 6 TON'},
    {...row,at:end+1,number:2,askSource:'Future'}
  ],{},end);
  assert.ok(text.includes('Fragment · 1/0/0'));
  assert.ok(text.includes('MRKT через Bubble · 0/1/0'));
  assert.ok(text.includes('Bubble · 0/0/1'));
  assert.ok(text.includes('Telegram @buyer · 0/0/1'));
  assert.ok(text.includes('Portals · 0/1/0'));
  assert.ok(text.includes('Getgems · 1/0/0'));
  assert.doesNotMatch(text,/Future/);
});
test('Большое число каналов не переполняет сообщение, неизвестные источники учитываются',async()=>{
  const events=Array.from({length:200},(_,i)=>({type:'lead',at:now,room:'1',currency:'TON',
    collection:'Gift',number:i+1,askSource:'Telegram @seller_'+i,bidSource:'Telegram @buyer_'+i}));
  const text=await spreadStats(events,{},now);
  assert.ok(text.length<4096);
  assert.match(text,/Остальные ·/);
  assert.match(await spreadStats([{...events[0],askSource:null}],{},now),/Неизвестно · 1\/1\/1/);
});
test('rolling day excludes its left boundary and reports elapsed time since the first valid signal in Moscow',async()=>{
  const start=Date.UTC(2026,11,1,22,5), end=start+49*hour+7*60000;
  const gift=(at,room,number=1)=>({type:'lead',collection:'Gift',number,at,room,currency:'TON',rates:{RUB:'100'}});
  const text=await spreadStats([gift(end,'0.1'),gift(end-24*hour,'1',2),gift(start,'2'),
    gift(end-24*hour+1,'0.3'),gift(start-hour,'bad'),gift(end+1,'100')],{},end);
  assert.match(text,/1 ч · [^\n]+ · 0,1 TON/);
  assert.match(text,/24 ч · [^\n]+ · 0,3 TON \(≈ 30,00 ₽\)/);
  assert.match(text,/За всё время · 3 TON/);
  assert.match(text,/С 02\.12\.2026, 01:05 МСК · время работы неизвестно/);
  assert.match(await spreadStats([gift(start,'2')],{},end,()=>({ms:hour+120000,estimated:true})),/в работе ≈ 1 ч 2 мин/);
  assert.match(await spreadStats([],{},end),/Сигналов пока нет/);
  assert.match(await spreadStats([gift(end,'1')],{},end,()=>({ms:0})),/меньше минуты/);
});
const first = {type:'lead',at:10,currency:'GRAM',room:'0.3',
  text:'Предварительная связка · Bow Tie #10\nКурс Portals на 09:14 МСК · 1 GRAM ≈ 80,5 ₽'};
const repeat = {type:'signal',at:now,signal:{name:'Bow-Tie',number:10,profit:'0.1'},rates:{RUB:'81'}};

test('uses the earliest spread per physical gift in each window, even across venues and changed quotes', async () => {
  const events = [repeat, first, {...first, at:now+1, room:'999'},
    {type:'lead',at:now-hour,currency:'TON',room:'0.2',collection:'Bow Tie',number:11,rates:{RUB:'100'}},
    {type:'lead',at:now-5,currency:'GRAM',room:'0.5',collection:'Другой подарок',number:10,rates:{RUB:'70'}},
    {type:'paper',at:now,signal:{profit:'500'}}, {type:'trade-sell',at:now}];
  const result = await spreadStats(events,{},now);
  assert.match(result,/1 ч · [^\n]+ · 0,6 TON \(≈ 43,10 ₽\)/);
  assert.match(result,/За всё время · 1 TON \(≈ 79,15 ₽\)/);
  assert.doesNotMatch(result,/сделок|покупки|\/sell|\/buy|последний доступный/);
});

test('older leads without saved rates use the fallback only for RUB and preserve small spreads', async () => {
  const older = {...first,room:'0.00001',text:'Предварительная связка · Whip Cupcake #67268'};
  const result = await spreadStats([older,repeat],{RUB:'1000'},now);
  assert.match(result,/За всё время · 0,10001 TON \(≈ 8,11 ₽\)/);
  assert.match(result,/последний курс/);
  assert.match(await spreadStats([older,repeat],{},now),/За всё время · 0,10001 TON \(≈ 8,10 ₽\)/);
  assert.match(await spreadStats([older],{},now),/0,00001 TON \(курс ₽ недоступен\)/);
});

test('ignores malformed events and does not add unsupported currencies to TON', async () => {
  const other = {type:'lead',at:now,currency:'XTR',room:'12',collection:'Snake Box',number:2};
  const result = await spreadStats([other,{...other,room:'-',number:4}],{},now);
  assert.match(result,/За всё время · 0 TON \(≈ 0,00 ₽\) \+ 12 XTR/);
  assert.match(await spreadStats([],{},now),/1 ч · [^\n]+ · 0 TON \(≈ 0,00 ₽\)/);
});
