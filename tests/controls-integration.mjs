import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {mkdtempSync,writeFileSync,appendFileSync,readFileSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
const here=dirname(fileURLToPath(import.meta.url)),root=dirname(here),dir=mkdtempSync(join(tmpdir(),'gift-controls-'));
writeFileSync(join(dir,'telegram.json'),JSON.stringify({bot:1234,chat:9876,username:'demo_fake_bot'}));
const socket=createServer();
socket.listen(0,'127.0.0.1');
await once(socket,'listening');
const miniAppPort=socket.address().port;
await new Promise(resolve=>socket.close(resolve));
const miniAppUrl='https://gift-example.invalid/';
writeFileSync(join(dir,'tma.json'),JSON.stringify({port:miniAppPort,publicUrl:miniAppUrl}));
const rows=name=>existsSync(join(dir,name))?readFileSync(join(dir,name),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
const messages=()=>rows('tg-messages.jsonl');
let id=100;
const send=(text,owner=9876,chat=owner,type='private')=>appendFileSync(join(dir,'commands.jsonl'),JSON.stringify({update_id:++id,message:{chat:{type,id:chat},from:{id:owner},text}})+'\n');
async function until(test,label,timeout=30000){const end=Date.now()+timeout;while(Date.now()<end){if(test())return;await wait(50);}throw Error('Timeout: '+label);}
function start(){
  const child=spawn(process.execPath,['--import',pathToFileURL(join(here,'controls-fixture.mjs')).href,join(root,'scanner.mjs'),'watch'],
    {env:{...process.env,GIFT_DATA_DIR:dir,GIFT_PORTALS_KEY:'fixture',GIFT_TELEGRAM_TOKEN:'1234:mocked_local_test_token',GIFT_SWIFT_KEY:'',GIFT_GROUP_SESSION:''}});
  let log='';for(const stream of [child.stdout,child.stderr]){stream.setEncoding('utf8');stream.on('data',s=>log+=s);}
  return {child,log:()=>log,done:new Promise(resolve=>child.on('close',resolve))};
}
let watch=start();
try {
  await until(()=>messages().some(m=>m.text.startsWith('Управление поиском готово.')),'keyboard delivered');
  assert.equal(rows('market-requests.jsonl').length,0,'idle listener must not scan');
  send('/start',1111);send('▶️ Запустить',1111);send('/stop',1111);send('/start',1111);
  send('/start',9876,7777,'group');send('/start@different_bot');send('ℹ️ Статус');
  await until(()=>messages().filter(m=>m.chat_id===1111 && m.text.startsWith('Подписка включена.')).length===2,'public subscription and resubscription');
  assert.ok(messages().some(m=>m.chat_id===1111 && m.text.startsWith('Подписка отключена.')));
  await until(()=>messages().some(m=>m.text.startsWith('Поиск остановлен. Обработчик')),'status while idle');
  assert.equal(rows('market-requests.jsonl').length,0,'public subscribers and group chats must not control scanning');
  send('▶️ Запустить');
  await until(()=>existsSync(join(dir,'request-pending')),'first request');
  send('⏹ Остановить');
  await until(()=>messages().some(m=>m.text.startsWith('Поиск остановлен. Бот остаётся')),'stop during request');
  await wait(1800);
  assert.equal(rows('market-requests.jsonl').length,1,'in-flight catalog may finish; next requests must not begin');
  assert.equal(messages().filter(m=>m.text.includes('\nКупить · ')).length,0,'no alerts after stop');
  send('▶️ Запустить');send('▶️ Запустить');
  await until(()=>messages().some(m=>m.text.includes('Прибыль после комиссии')),'resumed scanner sends alerts',40000);
  send('/stop@demo_fake_bot');
  await until(()=>messages().filter(m=>m.text.startsWith('Поиск остановлен. Бот остаётся')).length===2,'second stop');
  const alerts=messages().filter(m=>m.text.includes('\nКупить · ')).length;
  send('📊 Статистика');send('ℹ️ Статус');
  await until(()=>messages().some(m=>m.text.startsWith('📊 Статистика')),'statistics while stopped');
  await wait(1200);
  assert.equal(messages().filter(m=>m.text.includes('\nКупить · ')).length,alerts);
  assert.equal(JSON.parse(readFileSync(join(dir,'scan-control.json'))).enabled,false);
  assert.ok(messages().every(m=>[9876,1111].includes(m.chat_id)));
  assert.ok(messages().some(m=>m.chat_id===1111 && m.text.includes('Прибыль после комиссии')));
  const at=Date.now();
  appendFileSync(join(dir,'events.jsonl'),JSON.stringify({type:'trade',status:'bought',at,
    giftName:'Личный подарок',number:17,paid:'8',venue:'Portals'})+'\n');
  send('/portfolio',1111);send('💼 Баланс и сделки',9876,7777,'group');send('/portfolio@demo_fake_bot');
  await until(()=>messages().some(m=>m.text.startsWith('💼 Баланс и сделки')),'owner portfolio');
  const portfolios=messages().filter(m=>m.text.startsWith('💼 Баланс и сделки'));
  assert.deepEqual(portfolios.map(m=>m.chat_id),[9876]);
  assert.match(portfolios[0].text,/доступно 25 GRAM · в резерве 3 GRAM/);
  assert.match(portfolios[0].text,/Покупка Личный подарок #17/);
  assert.ok(messages().every(m=>m.chat_id===9876 || !m.text.includes('Личный подарок')));
  send('/app',1111);send('/app@demo_fake_bot');
  await until(()=>messages().some(m=>m.text.startsWith('Балансы, сделки и наблюдения')),'Mini App launch');
  const launch=messages().filter(m=>m.reply_markup?.inline_keyboard?.[0]?.[0]?.web_app?.url===miniAppUrl);
  assert.ok(launch.length>=2);
  assert.ok(launch.every(m=>m.chat_id===9876));
  const unauthorized=await fetch('http://127.0.0.1:'+miniAppPort+'/api/overview',{method:'POST'});
  assert.equal(unauthorized.status,401);
  const worker=JSON.parse(readFileSync(join(dir,'restart-worker.json'))).worker;
  writeFileSync(join(dir,'listener-status.json'),JSON.stringify({workerRunning:true,instanceId:'test',at:new Date().toISOString()}));
  const restart=id=>writeFileSync(join(dir,'restart-request.json'),JSON.stringify({worker:id,listener:'test',at:Date.now()}));
  restart('older-instance');await wait(1300);assert.equal(watch.child.exitCode,null);
  restart(worker);
  await until(()=>watch.child.exitCode!==null,'graceful background restart',12000);
  assert.equal(watch.child.exitCode,0);
  writeFileSync(join(dir,'commands.jsonl'),'');
  const requestCount=rows('market-requests.jsonl').length;
  watch=start();send('ℹ️ Статус');
  const before=messages().length;
  await until(()=>messages().length>before,'reply after restart');
  await wait(800);
  assert.equal(rows('market-requests.jsonl').length,requestCount,'pause survives process restart');
  assert.ok(messages().at(-1).text.startsWith('Поиск остановлен. Обработчик'));
  console.log('OK: idle listener, owner-only controls, portfolio and Mini App, start/stop buttons, stop during request, resume, duplicate start, paused stats, persisted pause.');
} catch(e){console.error(watch.log());throw e;}
finally {watch.child.kill();await watch.done;}

