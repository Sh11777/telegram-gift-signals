import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {copyFileSync,existsSync,mkdtempSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
const scratch=dirname(fileURLToPath(import.meta.url));
const run=mkdtempSync(join(tmpdir(),'gift-signals-test-')),dir=join(run,'data');
mkdirSync(dir);
mkdirSync(join(run,'app'));
for (const name of ['scanner.mjs','uptime.mjs','ygift.mjs','market.mjs','portals.mjs','portals-trading.mjs','getgems-route.mjs','portfolio.mjs','route-simulation.mjs','scan-report.mjs','tma-server.mjs','telegram.mjs','demo.mjs','settings.json',
  'cross-market.mjs','public-market.mjs','external-sources.mjs','chat-feed.mjs','group-reader.mjs','telegram-market.mjs','swift.mjs','stats.mjs','gift-history.mjs','getgems-onchain.mjs','scan-control.mjs']) {
  copyFileSync(join(dirname(scratch),name),join(run,'app',name));
}
const cfg=join(run,'app/settings.json');
const settings=JSON.parse(readFileSync(cfg));
settings.paperCheckSeconds=1;
settings.pauseBetweenCyclesSeconds=1;
writeFileSync(cfg,JSON.stringify(settings));
const env={...process.env,GIFT_GROUP_SESSION:'',GIFT_SWIFT_KEY:'',GIFT_DATA_DIR:dir,GIFT_PORTALS_KEY:'fixture',GIFT_TELEGRAM_TOKEN:'1234:mocked_local_test_token'};
function start(args){
  const proc=spawn(process.execPath,['--import',pathToFileURL(join(scratch,'telegram-fixture.mjs')).href,join(run,'app/scanner.mjs'),...args],{env});
  let output='';
  for(const s of [proc.stdout,proc.stderr]){s.setEncoding('utf8');s.on('data',data=>{output+=data;
    const pair=output.match(/start=(pair_[0-9a-f]{30})/);if(pair)writeFileSync(join(dir,'pair-code'),pair[1]);});}
  const done=new Promise(resolve=>proc.on('close',code=>resolve({code,output})));
  return {proc,done};
}
const pair=await start(['telegram']).done;
assert.equal(pair.code,0,pair.output);
assert.equal(JSON.parse(readFileSync(join(dir,'telegram.json'))).chat,9876);
const watch=start(['watch']);
const events=()=>existsSync(join(dir,'events.jsonl'))?readFileSync(join(dir,'events.jsonl'),'utf8').trim().split('\n').map(JSON.parse):[];
const messages=()=>readFileSync(join(dir,'tg-messages.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
try {
  const end=Date.now()+45000;
  while(Date.now()<end && !(events().some(e=>e.type==='paper') && events().some(e=>e.type==='lead') &&
    messages().some(m=>m.text.startsWith('Расчёт на момент сигнала')) &&
    messages().some(m=>m.text.includes('За всё время · 8,2 TON'))))await wait(250);
  assert.equal(events().filter(e=>e.type==='signal').length,1);
  assert.ok(events().some(e=>e.type==='paper'&&e.status==='same'));
  assert.ok(events().some(e=>e.type==='sent'));
  const alert=messages().find(m=>m.text.includes('Прибыль после комиссии'));
  assert.match(alert.text,/Купить · Portals · 19 GRAM · 1\s900,00 ₽/);
  assert.match(alert.text,/Продать · Portals · 20 GRAM · 2\s000,00 ₽/);
  assert.match(alert.text,/Прибыль после комиссии · 0,6 GRAM · 60,00 ₽/);
  assert.equal(alert.text.split('\n').length,5);
  const collectionUrl='https://t.me/portals/market?startapp=collection-00000000-0000-4000-8000-000000000001';
  assert.deepEqual(alert.reply_markup.inline_keyboard[0][1],{text:'Коллекция в Portals',url:collectionUrl});
  assert.deepEqual(alert.reply_markup.inline_keyboard.map(row=>row.map(button=>button.text)),[['Открыть лот','Коллекция в Portals']]);
  assert.ok(messages().some(m=>m.text.startsWith('Повторная проверка')));
  assert.equal(messages().filter(m=>m.text.startsWith('Чат подключён.')).length,1);
  assert.ok(messages().some(m=>m.chat_id===1111 && m.text.startsWith('Подписка включена.')));
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'telegram-subscribers.json'))).chats.sort((a,b)=>a-b),[1111,9876]);
  assert.ok(messages().some(m=>m.text.startsWith('Сканер Portals запущен.') && m.text.includes('Любой плюс после комиссии.')));
  assert.ok(messages().every(m=>[9876,1111].includes(m.chat_id)));
  assert.ok(messages().some(m=>m.chat_id===1111 && m.text.includes('Прибыль после комиссии')));
  const menuCalls=readFileSync(join(dir,'menu.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(menuCalls.find(call=>call.scope?.chat_id===9876).commands.map(c=>c.command),['start','stop','stats','portfolio','status']);
  assert.deepEqual(menuCalls.find(call=>!call.scope).commands.map(c=>c.command),['start','stop','status']);
  assert.ok(menuCalls.some(call=>call.chat_id===9876 && call.menu_button?.type==='commands'));
  const summaries=messages().filter(m=>m.text.startsWith('📊 Статистика'));
  assert.equal(summaries.length,3);
  assert.match(summaries.at(-1).text,/За всё время · 8,2 TON \(≈ 820,00 ₽\)/);
  assert.ok(summaries.at(-1).text.includes('MRKT через Bubble · 1/1/1'));
  assert.ok(summaries.at(-1).text.includes('Продажа · час/сутки/всё время\nPortals · 2/2/2'));
  for(const summary of summaries){
    assert.match(summary.text,/1 ч[\s\S]+24 ч[\s\S]+За всё время/);
    assert.match(summary.text,/МСК · |Сигналов пока нет/);
    assert.equal(summary.reply_markup.keyboard[0][0].text,'▶️ Запустить');
    assert.equal(summary.reply_markup.keyboard[0][1].text,'⏹ Остановить');
    assert.equal(summary.reply_markup.keyboard[1][0].text,'📊 Статистика');
    assert.equal(summary.reply_markup.keyboard[2][0].text,'💼 Баланс и сделки');
  }
  const lead=messages().find(m=>m.text.startsWith('Test Gift #21'));
  assert.equal(lead.text.split('\n').length,5);
  assert.match(lead.text,/Купить · Bubble · MRKT · 12 GRAM · 1\s200,00 ₽/);
  assert.match(lead.text,/Продать · Portals · 20 GRAM · 2\s000,00 ₽/);
  assert.match(lead.text,/Остаток до переноса и других сборов · 7,6 GRAM · 760,00 ₽/);
  assert.match(lead.text,/Курс Portals на \d{2}:\d{2} МСК · 1 GRAM ≈ 100 ₽/);
  assert.equal(lead.reply_markup.inline_keyboard[0][0].url,'https://t.me/bubbl/app?startapp=gift-11');
  const checked=messages().find(m=>m.text.startsWith('Заявка активна'));
  assert.match(checked.text,/После комиссии Portals · 19,6 GRAM/);
  assert.equal(checked.reply_markup.inline_keyboard[0][0].url,collectionUrl);
  assert.match(checked.text,/«Офферы» → «По атрибутам»/);
  assert.ok(messages().some(m=>m.text.startsWith('Расчёт на момент сигнала') && m.text.includes('Учтённые расходы')));
  assert.equal(lead.reply_markup.inline_keyboard[0][1].url,collectionUrl);
  assert.deepEqual(lead.reply_markup.inline_keyboard.map(row=>row.map(button=>button.text)),[['Открыть лот','Коллекция в Portals']]);
} finally { watch.proc.kill(); await watch.done; }
const check=await start(['check',events().find(e=>e.type==='signal').code]).done;
assert.equal(check.code,0); assert.match(check.output,/0\.6 GRAM/);
const report=await start(['report']).done;
assert.equal(report.code,0); assert.match(report.output,/Те же цены: 1/);
// Both gifts become eligible for scanning again after a day and a process restart.
const aged=events().map(e=>({...e,at:e.at-2*86400000}));
writeFileSync(join(dir,'events.jsonl'),aged.map(e=>JSON.stringify(e)).join('\n')+'\n');
const deliveredAlerts=()=>messages().filter(m=>m.text.includes('Купить · ') && m.text.includes('\nПродать · ')).length;
const before=deliveredAlerts();
const restarted=start(['watch']);
try {
  const end=Date.now()+25000;
  while (Date.now()<end && !events().slice(aged.length).some(e=>e.type==='paper')) await wait(200);
  const newEvents=events().slice(aged.length);
  assert.ok(newEvents.some(e=>e.type==='lead') && newEvents.some(e=>e.type==='signal'));
  assert.equal(newEvents.filter(e=>e.type==='notice-reserved').length,0);
  assert.equal(deliveredAlerts(),before);
} finally { restarted.proc.kill(); await restarted.done; }
console.log('OK: public subscription and opt-out, owner-only controls, full scan, Telegram alert, paper observation and CLI recheck/report.');

