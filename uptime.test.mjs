import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {activeTime,recover} from './uptime.mjs';

const folder=()=>mkdtempSync(join(tmpdir(),'gift-runtime-'));
test('Pauses, sleep, shutdown and ordinary restarts excluded, quick update counted once',()=>{
  const dir=folder();
  let t=1000000;
  const start=()=>activeTime(dir,true,()=>t);
  let clock=start();
  t+=10000;clock.set(false);
  t+=600000;clock.set(true);
  t+=20000;clock.set(true);
  t+=3600000;assert.equal(clock.duration(0,t).ms,30000);
  t+=5000;clock.close();
  t+=15000;clock=start();
  assert.equal(clock.duration(0,t).ms,35000);
  t+=10000;clock.close(true);
  t+=20000;clock=start();
  assert.equal(clock.duration(0,t).ms,65000);
  assert.equal(clock.duration(t-5000,t).ms,5000);
  clock.close(true);t+=180000;clock=start();
  assert.equal(clock.duration(0,t).ms,65000);
  clock.close();
});
test('Old logs cross midnight but never bridge offline days or a manual stop',()=>{
  const dir=folder(),row=time=>time+' · Test: заявок 1';
  writeFileSync(join(dir,'watch-20261202-235900.log'),[row('23:59:40'),row('00:00:20'),'Управление · поиск остановлен',row('00:01:00'),row('00:01:30')].join('\n'));
  writeFileSync(join(dir,'watch-20261207-091000-123.log'),[row('09:10:00'),row('09:10:15')].join('\n'));
  const data=recover(dir,Date.UTC(2026,11,7,7),true);
  assert.equal(data.estimated,true);
  assert.equal(data.spans.length,3);
  assert.equal(data.spans.reduce((ms,[a,b])=>ms+b-a,0),85000);
});
