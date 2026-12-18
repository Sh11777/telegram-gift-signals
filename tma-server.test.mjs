import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {once} from 'node:events';
import test from 'node:test';
import {authorizeMiniApp,createMiniAppServer} from './tma-server.mjs';

const token='1234:local_test_bot_token';
const ownerId=9876;
const signed=(id,at)=>{
  const data = new URLSearchParams({query_id:'test-query',auth_date:String(Math.floor(at/1000)),
    user:JSON.stringify({id,first_name:'Тест'}),signature:'test-Telegram-signature'});
  const check=[...data.keys()].sort().map(key=>key+'='+data.get(key)).join('\n');
  const key=createHmac('sha256','WebAppData').update(token).digest();
  data.set('hash',createHmac('sha256',key).update(check).digest('hex'));
  return data.toString();
};

test('Telegram signature, date, distinct fields and owner ID are required',()=>{
  const now=Date.now();
  const good=signed(ownerId,now);
  assert.equal(authorizeMiniApp(good,token,ownerId,now),200);
  assert.equal(authorizeMiniApp(signed(1111,now),token,ownerId,now),403);
  assert.equal(authorizeMiniApp(signed(ownerId,now-3601000),token,ownerId,now),401);
  assert.equal(authorizeMiniApp(signed(ownerId,now+120000),token,ownerId,now),401);
  assert.equal(authorizeMiniApp(good+'&user=%7B%22id%22%3A9876%7D',token,ownerId,now),401);
  assert.equal(authorizeMiniApp(good.replace('test-query','changed'),token,ownerId,now),401);
  assert.equal(authorizeMiniApp(null,token,ownerId,now),401);
});

async function listen(t,options) {
  const server=createMiniAppServer(options);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return 'http://127.0.0.1:'+server.address().port;
}

test('Mini App data stays private and the server caches only authorized snapshots',async t=>{
  let calls=0;
  const url=await listen(t,{token,ownerId,loadOverview:()=>({privateFixture:++calls})});
  const post=initData=>fetch(url+'/api/overview',{method:'POST',
    headers:initData?{Authorization:'tma '+initData}:{}});
  const landing=await fetch(url);
  assert.match(await landing.text(),/data-mode="live"/);
  assert.equal((await fetch(url+'/api/overview')).status,405);
  assert.equal((await post(null)).status,401);
  assert.equal((await post(signed(1111,Date.now()))).status,403);
  assert.equal(calls,0);
  const permitted=await post(signed(ownerId,Date.now()));
  assert.equal(permitted.status,200);
  assert.equal((await permitted.json()).privateFixture,1);
  assert.equal(permitted.headers.get('cache-control'),'no-store');
  assert.equal((await (await post(signed(ownerId,Date.now()))).json()).privateFixture,1);
});

test('local Mini App demo serves synthetic balances, history and observations',async t=>{
  const url=await listen(t,{demo:true,loadOverview:()=>assert.fail('demo accessed real data')});
  const html=await (await fetch(url)).text();
  assert.match(html,/data-mode="demo"/);
  assert.doesNotMatch(html,/telegram-web-app\.js/);
  assert.equal((await fetch(url+'/app.css')).status,200);
  assert.equal((await fetch(url+'/app.js')).status,200);
  const data=await (await fetch(url+'/api/overview',{method:'POST'})).json();
  assert.equal(data.portfolio.balances.length,4);
  assert.equal(data.portfolio.trades.length,5);
  assert.equal(data.observation.routeChecks.length,3);
});
