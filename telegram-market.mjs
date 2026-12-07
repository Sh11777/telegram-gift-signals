import {display} from './market.mjs';

const kinds=['listing','price','delisting','sale'];
const ttl=90000;
export function telegramListingBook() {
  const rows=new Map();
  function update(event,now=Date.now()) {
    if (event?.type!=='event' || event.market!=='telegram' || !kinds.includes(event.event)) return;
    const g=event.gift;
    if (!/^[a-z][a-z0-9]{1,60}$/i.test(g?.slug ?? '') || !Number.isSafeInteger(g.num) || g.num<1) return;
    const url='https://t.me/nft/'+g.slug+'-'+g.num, at=Date.parse(event.at);
    if (!Number.isFinite(at) || at>now+1000 || now-at>ttl || at<(rows.get(url)?.at ?? 0)) return;
    // Keep the timestamp of a removal so a late price update cannot restore the item.
    const entry={at,quote:null}, previous=rows.get(url);
    if (previous?.at===at && !previous.quote) return;
    rows.delete(url);
    rows.set(url,entry);
    if (rows.size>5000) rows.delete(rows.keys().next().value);
    if (!['listing','price'].includes(event.event) || !g.title || g.title.toLowerCase().replace(/[^a-z0-9]/g,'')!==g.slug.toLowerCase()) return;
    const p=event.price;
    if (!(Number.isSafeInteger(p?.amount) || typeof p?.amount==='string') || !/^[1-9]\d{0,26}$/.test(String(p.amount))) return;
    const isGram=/^(ton|gram)$/i.test(p.currency);
    if (!isGram && !(p.currency==='xtr' && !g.resaleTonOnly)) return;
    const shown=isGram?g.resellAmountTon:g.resellAmountStars;
    if (String(p.amount)!==String(shown)) return;
    // Telegram can publish a second, explicit buy price in nanograms for a Stars listing.
    const tonPrice=typeof g.resellAmountTon==='string' && /^[1-9]\d{0,26}$/.test(g.resellAmountTon) ? g.resellAmountTon : null;
    const traits={};
    for (const [k,v] of [['model',g.model],['symbol',g.pattern],['backdrop',g.backdrop]]) if (typeof v==='string' && v) traits[k]=v;
    entry.quote={side:'ask',source:'Рынок Telegram',venue:'telegram',feed:'see',collection:g.title,number:g.num,traits,
      currency:isGram||tonPrice?'GRAM':'XTR',price:isGram||tonPrice?display(BigInt(tonPrice??p.amount)):String(p.amount),seenAt:Math.min(at,now),
      expiresAt:at+ttl,url};
  }
  function current(q,now=Date.now()) {
    const live=rows.get(q.url)?.quote;
    return live && live.expiresAt>now?live:null;
  }
  return {update,current,clear:()=>rows.clear(),list(now=Date.now()){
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
  let socket,ready=false,retry=0,state='ожидает подключения',lastFrame=0;
  function connect() {
    if (!Socket) {state='нужен Node.js с WebSocket';return;}
    if (socket && Date.now()-lastFrame>75000) {try {socket.close();} catch {} socket=null;ready=false;book.clear();}
    if (socket || Date.now()<retry) return;
    lastFrame=Date.now();
    const ws=socket=new Socket('wss://live.see.tg/v1/ws');
    retry=lastFrame+15000;
    state='подключение';
    ws.onmessage=({data})=>{
      if (socket!==ws || typeof data!=='string') return;
      lastFrame=Date.now();
      try {
        const event=JSON.parse(data);
        if (event.type==='hello' || event.type==='kind_enabled') {
          ws.send(JSON.stringify({type:'subscribe',events:kinds,markets:['telegram']}));
        } else if (event.type==='subscribed') {
          ready=kinds.every(k=>event.events?.includes(k));
          state=ready?'онлайн':'неполная лента'; if(!ready) book.clear();
        } else if (event.type==='error' || (event.type==='kind_disabled' && event.events?.some(k=>kinds.includes(k)))) {
          ready=false;book.clear();state='данные временно недоступны';
        } else if (ready) book.update(event);
      } catch { /* An incomplete frame never becomes a quote. */ }
    };
    ws.onerror=()=>{if(socket===ws){ready=false;book.clear();state='ошибка подключения';}};
    ws.onclose=()=>{if(socket===ws){ready=false;book.clear();socket=null;retry=Date.now()+15000;state='переподключение';}};
  }
  return {connect,list:()=>ready?book.list():[],current:q=>ready?book.current(q):null,
    status:()=>state+(ready?' · лотов '+book.list().length:''),
    close(){const old=socket;socket=null;ready=false;book.clear();try{old?.close();}catch{}}};
}
