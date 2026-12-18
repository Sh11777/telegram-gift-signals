import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {collectDailyTrades,portfolioPage,portfolioView,tonAddress} from './portfolio.mjs';
import {runRouteSimulation} from './route-simulation.mjs';
import {units} from './market.mjs';

const wallet='0:ca6e321c7cce9ecedf0a8ca2492ec8592494aa5fb5ce0387dff96ef6af982a3e';
const stable='EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';
const stableRaw='0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe';
const today=Date.UTC(2026,11,18,21,30);
const sold={type:'trade',status:'sold',at:today-10000,tradeId:'demo-1',giftName:'Учебный',number:42,
  paid:'8',soldFor:'7.5',net:'7.35',profit:'-0.65'};

test('daily report respects Moscow midnight, ignores signals and counts recovered operations once',async ()=>{
  const data=await collectDailyTrades([
    {type:'trade',status:'bought',at:today-2000,occurredAt:Date.UTC(2026,11,18,20,59),paid:'8'},
    {type:'trade',status:'bought',at:today-2100,occurredAt:Date.UTC(2026,11,18,21,0),tradeId:'demo-1',paid:'8'},
    sold,{...sold,at:today-1000,recovered:true},
    {...sold,type:'signal',tradeId:'not-a-trade'},
    {...sold,at:today+1000,tradeId:'future'},
  ],today);
  assert.equal(data.date,'19.12.2026');
  assert.equal(data.buys,1);
  assert.equal(data.sells,1);
  assert.equal(data.result,units('0')-units('0.65'));
  assert.equal(data.spent,units('8'));
  assert.equal(data.received,units('7.35'));
  assert.match(data.rows[0],/00:29 · Portals · Продажа Учебный #42/);
});

test('reads distinct balance types, counts a shared address once and marks unsupported balances',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'gift-portfolio-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  assert.equal(tonAddress(stable),stableRaw);
  assert.equal(tonAddress(stable.slice(0,-1)+'a'),null);
  writeFileSync(join(dir,'portfolio.json'),JSON.stringify({workingWallet:stable,profitWallet:stableRaw}));
  writeFileSync(join(dir,'portals-positions.json'),JSON.stringify([{cost:'8.2',phase:'selling'}]));
  const requests=[];
  const api=async path=>{
    assert.equal(path,'users/wallets/');
    return {balance:'25',frozen_funds:'3'};
  };
  const request=async url=>{
    requests.push(url);
    if (url.pathname.endsWith('/jetton/wallets')) {
      assert.deepEqual(url.searchParams.getAll('owner_address'),[stableRaw]);
      return Response.json({jetton_wallets:[{balance:'1234567',owner:stableRaw,jetton:stable}]});
    }
    assert.deepEqual(url.searchParams.getAll('address'),[stableRaw]);
    return Response.json({accounts:[{address:stableRaw,balance:'12340000000'}]});
  };
  const view=await portfolioView(dir,[sold],{api,request,rates:{RUB:'65'},now:today});
  assert.equal(requests.length,2);
  assert.match(view.summary,/доступно 25 GRAM · в резерве 3 GRAM/);
  assert.match(view.summary,/12.34 GRAM · 1.234567 USDT/);
  assert.match(view.summary,/кошелёк прибыли · совпадает с рабочим/i);
  assert.match(view.summary,/Bubble · баланс аккаунта не подключён/);
  assert.match(view.summary,/занято 8.2 GRAM · операций на сверке 1/);
  assert.match(view.summary,/-0.65 GRAM \(≈ -42,25 ₽/);
  assert.match(portfolioPage(view),/Продажа Учебный #42/);

  writeFileSync(join(dir,'portfolio.json'),JSON.stringify({workingWallet:wallet,profitWallet:stableRaw}));
  const missing=await portfolioView(dir,[],{request:async()=>new Response(null,{status:429}),now:today});
  assert.match(missing.summary,/GRAM недоступно · USDT недоступно/);
  assert.match(missing.summary,/Portals · API не подключён/);
});

test('portfolio pagination retains every trade within Telegram message limits',()=>{
  const rows=Array.from({length:50},(_,i)=>'Сделка '+i+' '+('a'.repeat(220)));
  const summary='Балансы';
  const found=[];
  for(let page=1; page<=5;page++) {
    const text=portfolioPage({summary,rows},page);
    assert.ok(text.length<4096);
    found.push(...text.split('\n').filter(line=>line.startsWith('Сделка ')));
  }
  assert.deepEqual(found,rows);
});

test('offline cross-venue simulation waits for receipt, then covers a sale, loss, and a delayed buyer',async ()=>{
  const results=await runRouteSimulation(()=>{});
  assert.deepEqual(results.map(outcome=>outcome.profit),['0.62','-0.85','0.326']);
  assert.deepEqual(results.map(outcome=>outcome.notices),[0,0,1]);
});
