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
for (const name of ['scanner.mjs','market.mjs','portals.mjs','telegram.mjs','demo.mjs','settings.json']) {
  copyFileSync(join(dirname(scratch),name),join(run,'app',name));
}
const cfg=join(run,'app/settings.json');
const settings=JSON.parse(readFileSync(cfg));
settings.paperCheckSeconds=1;
settings.pauseBetweenCyclesSeconds=1;
writeFileSync(cfg,JSON.stringify(settings));
const env={...process.env,GIFT_DATA_DIR:dir,GIFT_PORTALS_KEY:'fixture',GIFT_TELEGRAM_TOKEN:'1234:mocked_local_test_token'};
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
  while(Date.now()<end && !(events().some(e=>e.type==='paper')&&messages().some(m=>m.text.startsWith('Повторная проверка'))))await wait(250);
  assert.equal(events().filter(e=>e.type==='signal').length,1);
  assert.ok(events().some(e=>e.type==='paper'&&e.status==='same'));
  assert.ok(events().some(e=>e.type==='sent'));
  const alert=messages().find(m=>m.reply_markup);
  assert.ok(alert.reply_markup.inline_keyboard[0][1].url.includes('?start=check_'));
  assert.ok(messages().some(m=>m.text.startsWith('Повторная проверка')));
  assert.equal(messages().filter(m=>m.text.startsWith('Чат подключён.')).length,1);
  assert.ok(messages().some(m=>m.text.startsWith('Сканер Portals запущен.') && m.text.includes('Лимит покупки 25 GRAM')));
  assert.ok(messages().every(m=>m.chat_id===9876));
} finally { watch.proc.kill(); await watch.done; }
const check=await start(['check',events().find(e=>e.type==='signal').code]).done;
assert.equal(check.code,0); assert.match(check.output,/0\.6 GRAM/);
const report=await start(['report']).done;
assert.equal(report.code,0); assert.match(report.output,/Те же цены: 1/);
console.log('OK: private pairing, full scan, alert, Telegram recheck, paper observation, persistent journal and CLI recheck/report.');
