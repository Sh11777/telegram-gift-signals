import {display} from './market.mjs';

const kinds=['listing','price','delisting','sale'];
const ttl=90000;
const venues=new Map([['telegram','Рынок Telegram'],['mrkt','MRKT'],['getgems','Getgems']]);
const identity=(venue,url)=>venue+'|'+url.toLowerCase();
export function telegramListingBook() {
  const rows=new Map();
  function update(event,now=Date.now()) {
    if (event?.type!=='event' || !venues.has(event.market) || !kinds.includes(event.event)) return;
    const g=event.gift;
    if (!/^[a-z][a-z0-9]{1,60}$/i.test(g?.slug ?? '') || !Number.isSafeInteger(g.num) || g.num<1) return;
    const url='https://t.me/nft/'+g.slug+'-'+g.num, at=Date.parse(event.at);
    const key=identity(event.market,url);
    if (!Number.isFinite(at) || at>now+1000 || now-at>=ttl || at<(rows.get(key)?.at ?? 0)) return;
    // Keep the timestamp of a removal so a late price update cannot restore the item.
    const entry={at,quote:null}, previous=rows.get(key);
    if (previous?.at===at && !previous.quote) return;
    rows.delete(key);
    rows.set(key,entry);
    if (rows.size>5000) rows.delete(rows.keys().next().value);
    if (!['listing','price'].includes(event.event) || typeof g.title!=='string' || g.title.toLowerCase().replace(/[^a-z0-9]/g,'')!==g.slug.toLowerCase()) return;
    const p=event.price;
    if (!(Number.isSafeInteger(p?.amount) || typeof p?.amount==='string') || !/^[1-9]\d{0,26}$/.test(String(p.amount))) return;
    const isGram=/^(ton|gram)$/i.test(p.currency);
    if (!isGram && !(event.market==='telegram' && p.currency==='xtr' && !g.resaleTonOnly)) return;
    const shown=isGram?g.resellAmountTon:g.resellAmountStars;
    if (String(p.amount)!==String(shown)) return;
    // Telegram can publish a second, explicit buy price in nanograms for a Stars listing.
    const tonPrice=typeof g.resellAmountTon==='string' && /^[1-9]\d{0,26}$/.test(g.resellAmountTon) ? g.resellAmountTon : null;
    const traits={};
    for (const [k,v] of [['model',g.model],['symbol',g.pattern],['backdrop',g.backdrop]]) if (typeof v==='string' && v) traits[k]=v;
    entry.quote={side:'ask',source:venues.get(event.market),venue:event.market,feed:'see',collection:g.title,number:g.num,traits,
      currency:isGram||tonPrice?'GRAM':'XTR',price:isGram||tonPrice?display(BigInt(tonPrice??p.amount)):String(p.amount),seenAt:Math.min(at,now),
      expiresAt:at+ttl,url};
  }
  function current(q,now=Date.now()) {
    const live=rows.get(identity(q.venue,q.url))?.quote;
    return live && live.expiresAt>now?live:null;
  }
  function conflicts(q){
    const e=rows.get(identity(q.venue,q.url));
    return !!e && e.at>=q.seenAt && (!e.quote || e.quote.price!==q.price || e.quote.currency!==q.currency);
  }
  return {update,current,conflicts,clear:()=>rows.clear(),list(now=Date.now()){
    const active=[];
    for(const [url,e] of rows) {
      if(now-e.at>=ttl) rows.delete(url);
      else if(e.quote) active.push(e.quote);
    }
    return active;
  }};
}

export function telegramMarket(Socket=globalThis.WebSocket) {
  const book=telegramListingBook();
  let socket,ready=false,retry=0,state='ожидает подключения',lastFrame=0,watchdog,failures=0;
  function backoff(){
    retry=Date.now()+Math.min(120000,15000*2**Math.min(failures++,3));
  }
  function connect() {
    if (!Socket) {state='нужен Node.js с WebSocket';return;}
    watchdog??=setInterval(connect,5000).unref();
    if (socket && Date.now()-lastFrame>75000) {try {socket.close();} catch {} socket=null;ready=false;book.clear();}
    if (socket || Date.now()<retry) return;
    lastFrame=Date.now();
    retry=lastFrame+15000;
    let ws;
    try { ws=socket=new Socket('wss://live.see.tg/v1/ws'); }
    catch {state='ошибка подключения';backoff();return;}
    state='подключение';
    ws.onmessage=({data})=>{
      if (socket!==ws || typeof data!=='string') return;
      lastFrame=Date.now();
      try {
        const event=JSON.parse(data);
        if (event.type==='hello' || event.type==='kind_enabled') {
          ws.send(JSON.stringify({type:'subscribe',events:kinds,markets:[...venues.keys()]}));
        } else if (event.type==='subscribed') {
          ready=kinds.every(k=>event.events?.includes(k));
          state=ready?'онлайн':'неполная лента'; if(!ready) book.clear();
        } else if (event.type==='error' || (event.type==='kind_disabled' && event.events?.some(k=>kinds.includes(k)))) {
          ready=false;book.clear();state='данные временно недоступны';
        } else if (ready) {
          if(event.type==='event') failures=0;
          book.update(event);
        }
      } catch { /* An incomplete frame never becomes a quote. */ }
    };
    ws.onerror=()=>{if(socket===ws){ready=false;book.clear();socket=null;backoff();state='ошибка подключения';try{ws.close();}catch{}}};
    ws.onclose=()=>{if(socket===ws){ready=false;book.clear();socket=null;backoff();state='переподключение';}};
  }
  return {connect,list:()=>ready?book.list():[],current:q=>ready?book.current(q):null,conflicts:book.conflicts,
    status:()=>{
      if(!ready)return state;
      const rows=book.list();
      return state+' · лоты за 90 с · '+[...venues].map(([v,label])=>label+' '+rows.filter(q=>q.venue===v).length).join(', ');
    },
    close(){clearInterval(watchdog);watchdog=null;const old=socket;socket=null;ready=false;failures=retry=0;state='остановлена';book.clear();try{old?.close();}catch{}}};
}
