import {createHmac,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';

const assets = new Map([
  ['/', ['index.html','text/html']],
  ['/app.css',['app.css','text/css']],
  ['/app.js',['app.js','application/javascript']],
]);
const oneHour = 3600;

export function readTmaConfig(dir) {
  let settings;
  try { settings=JSON.parse(readFileSync(join(dir,'tma.json'),'utf8').replace(/^\uFEFF/,'')); }
  catch(error) {
    if (error.code !== 'ENOENT') throw Error('Проверь формат data/tma.json.');
    return {port:8787,publicUrl:null};
  }
  const port=settings?.port ?? 8787;
  if (!Number.isInteger(port) || port<1024 || port>65535) throw Error('Проверь номер порта в data/tma.json.');
  if (!settings?.publicUrl) return {port,publicUrl:null};
  try {
    const url=new URL(settings.publicUrl);
    if (url.protocol==='https:' && url.pathname==='/' && !url.search && !url.hash && !url.username && !url.password)
      return {port,publicUrl:url.href};
  } catch {}
  throw Error('Укажи адрес HTTPS без пути и параметров в data/tma.json.');
}

export function pairedOwner(dir,token) {
  if (!/^\d+:[\w-]{15,}$/.test(token ?? '')) throw Error('Для Mini App сначала подключи Telegram-бота через start.cmd telegram.');
  let pairing;
  try { pairing=JSON.parse(readFileSync(join(dir,'telegram.json'),'utf8')); }
  catch { throw Error('Для Mini App сначала привяжи чат владельца через start.cmd telegram.'); }
  if (Number(token.split(':',1)[0]) !== pairing?.bot || !Number.isSafeInteger(pairing.chat) || pairing.chat<=0)
    throw Error('Токен и привязка владельца Mini App не совпадают.');
  return pairing.chat;
}

export function authorizeMiniApp(initData,token,ownerId,now=Date.now()) {
  if (typeof initData!=='string' || !initData || initData.length>8192) return 401;
  const params=new URLSearchParams(initData);
  const fields=[...params.keys()];
  if (fields.length !== new Set(fields).size) return 401;
  const hash=params.get('hash');
  if (!/^[a-f0-9]{64}$/i.test(hash ?? '')) return 401;
  const authDate=params.get('auth_date');
  if (!/^\d{1,12}$/.test(authDate ?? '')) return 401;
  const age=Math.floor(now/1000)-Number(authDate);
  if (age>oneHour || age< -60) return 401;
  params.delete('hash');
  const check=[...params.keys()].sort().map(key=>key+'='+params.get(key)).join('\n');
  const key=createHmac('sha256','WebAppData').update(token).digest();
  const expected=createHmac('sha256',key).update(check).digest();
  if (!timingSafeEqual(expected,Buffer.from(hash,'hex'))) return 401;
  try { return JSON.parse(params.get('user'))?.id === ownerId ? 200 : 403; }
  catch { return 401; }
}

export function demoSnapshot(now=Date.now()) {
  const today=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short'}).format(now);
  return {at:now,portfolio:{
    date:today,result:'1.48',resultRub:'95,18',buys:3,sells:2,spent:'23.8',received:'17.28',wins:1,losses:1,
    balances:[
      {label:'Portals',value:'доступно 18,34 GRAM · в резерве 2 GRAM',note:'Средства на площадке'},
      {label:'Рабочий TON-кошелёк',value:'26,80 GRAM · 12 USDT',note:'Getgems и Fragment (on-chain)'},
      {label:'Кошелёк прибыли',value:'7,52 GRAM · 0 USDT',note:'Хранение выведенной прибыли'},
      {label:'Bubble',value:'баланс аккаунта не подключён',note:'Средства на площадке'},
    ],
    positions:{count:1,capital:'8.2',pending:0,line:'Открытые позиции Portals · 1 · занято 8.2 GRAM'},
    trades:[
      {kind:'sell',time:'19:48',venue:'Portals',gift:'Chill Flame #197124',amount:'7.56',profit:'-0.18',fee:'0.154286'},
      {kind:'buy',time:'19:43',venue:'Getgems',gift:'Chill Flame #197124',amount:'7.54'},
      {kind:'sell',time:'19:14',venue:'Portals',gift:'Ice Cream #272741',amount:'9.72',profit:'1.66',fee:'0.198368'},
      {kind:'buy',time:'19:09',venue:'Getgems',gift:'Ice Cream #272741',amount:'8.06'},
      {kind:'buy',time:'18:55',venue:'Portals',gift:'Toy Bear #42',amount:'8.2'},
    ],
  },observation:{hits:18,leads:7,checks:9,same:4,changed:2,gone:3,delayed:1,routeStarts:9,
    routeChecks:[{seconds:15,checked:9,original:7,any:8,room:7,min:15,max:26},
      {seconds:30,checked:9,original:5,any:7,room:5,min:31,max:44},
      {seconds:60,checked:9,original:2,any:4,room:3,min:62,max:76}]},
  signals:'📊 Статистика · МСК · до сборов за перенос\n1 ч · 1,1 GRAM · сигналов 2\n24 ч · 4,8 GRAM · сигналов 18'};
}

export function createMiniAppServer({token,ownerId,loadOverview,demo=false}) {
  if (!demo && (!token || !Number.isSafeInteger(ownerId) || typeof loadOverview!=='function'))
    throw Error('Для сервера Mini App нужны токен и привязка владельца.');
  let snapshot, inFlight;
  async function overview() {
    if (demo) return demoSnapshot();
    if (snapshot && Date.now()-snapshot.at<15000) return snapshot;
    if (!inFlight) inFlight=Promise.resolve().then(loadOverview)
      .then(data=>snapshot={...data,at:Date.now()}).finally(()=>{inFlight=null;});
    return inFlight;
  }
  const contentPolicy="default-src 'none'; script-src 'self' https://telegram.org; style-src 'self'; connect-src 'self'; "+
    "img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://*.telegram.org";
  const server=createServer({requestTimeout:12000,headersTimeout:8000},async(req,res)=>{
    const send=(code,type,data,extra={})=>{
      res.writeHead(code,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':contentPolicy,...extra});
      res.end(data);
    };
    const json=(code,data)=>send(code,'application/json',JSON.stringify(data));
    const path=req.url.split('?',1)[0];
    if (path==='/api/overview') {
      if (req.method!=='POST') return send(405,'application/json','{"error":"Недопустимый метод."}',{Allow:'POST'});
      const auth=req.headers.authorization;
      const code=demo ? 200 : authorizeMiniApp(auth?.startsWith('tma ') ? auth.slice(4) : null,token,ownerId);
      if (code!==200) return json(code,{error:code===403 ? 'Финансовый экран доступен только владельцу.' :
        'Открой Mini App из личного чата с ботом. Если сессия истекла, открой экран заново.'});
      try { return json(200,await overview()); }
      catch { return json(503,{error:'Сейчас не удалось собрать данные. Попробуй обновить экран.'}); }
    }
    if (req.method!=='GET' || !assets.has(path)) return send(404,'text/plain','Страница не найдена.');
    try {
      const [file,type]=assets.get(path);
      let data=readFileSync(new URL('./tma/'+file,import.meta.url),'utf8');
      if (demo && path==='/') data=data.replace('data-mode="live"','data-mode="demo"')
        .replace('<script defer src="https://telegram.org/js/telegram-web-app.js"></script>','');
      return send(200,type,data);
    } catch { return send(500,'text/plain','Не удалось открыть интерфейс.'); }
  });
  return server;
}
