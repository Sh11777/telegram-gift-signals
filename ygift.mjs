import {setTimeout as wait} from 'node:timers/promises';

const slug=s=>s.toLowerCase().replace(/[^a-z0-9]/g,'');
const ttl=5*60000;
export function ygiftQuotes(data,name,now=Date.now()){
  if(!data || typeof data.collection!=='string' || !slug(name) || slug(name)!==slug(data.collection) ||
    !Array.isArray(data.listings))return [];
  const rows=new Map();
  for(const l of data.listings){
    if(l?.marketplace!=='Telegram' || !Number.isSafeInteger(l.number) || l.number<1 ||
       l.gift!==data.collection+' #'+l.number || typeof l.url!=='string')continue;
    const id=/^https:\/\/t\.me\/nft\/([a-zA-Z0-9]+)-([1-9]\d*)$/.exec(l.url);
    if(!id || id[1].toLowerCase()!==slug(name) || id[2]!==String(l.number))continue;
    const at=Date.parse(l.last_seen_at);
    if(!Number.isFinite(at) || at>now || now-at>=ttl)continue;
    // Only the original listing price. The nested price object contains estimates.
    const ton=l.price_ton!=null;
    const price=String(ton?l.price_ton:l.price_stars);
    if(!(ton?/^\d{1,12}(?:\.\d{1,9})?$/:/^[1-9]\d{0,11}$/).test(price) || Number(price)<=0)continue;
    const traits={};
    for(const k of ['model','backdrop'])if(typeof l[k]==='string' && l[k].length<=80 && l[k])traits[k]=l[k];
    if((rows.get(l.number)?.seenAt??0)>=at)continue;
    rows.set(l.number,{side:'ask',venue:'telegram',feed:'ygift',source:'Telegram через Ygift',
      url:l.url,collection:data.collection,number:l.number,traits,price,currency:ton?'TON':'XTR',
      seenAt:at,expiresAt:at+ttl,credit:'https://ygift.app/g/'+slug(name)+'-'+l.number});
  }
  return [...rows.values()];
}

export function ygiftMarket(request=fetch){
  let next=0,pause=0,seq=0;
  async function read(name,number){
    if(Date.now()<pause)throw Error('Ygift · пауза после ошибки');
    const slot=Math.max(next,Date.now());
    next=slot+1200;
    if(slot>Date.now())await wait(slot-Date.now());
    if(Date.now()<pause)throw Error('Ygift · пауза после ошибки');
    const id=++seq;
    try{
      const response=await request('https://ygift.app/mcp',{method:'POST',redirect:'error',
        headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
        signal:AbortSignal.timeout(5000),body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',
          params:{name:'where_to_buy',arguments:{collection:name,number,limit:number?1:10}}})});
      if(!response.ok){
        const retry=response.headers.get('Retry-After');
        const ms=Number.isFinite(Number(retry))?Number(retry)*1000:Date.parse(retry)-Date.now();
        pause=Date.now()+Math.max(response.status===429?90000:30000,Number.isFinite(ms)?ms:0);
        throw Error('Ygift HTTP '+response.status);
      }
      const body=await response.text();
      const reply=JSON.parse(body.match(/^data:\s*(\{.*\})\s*$/m)?.[1]??body);
      const data=reply.result?.structuredContent;
      if(reply.id!==id || reply.error || reply.result?.isError || !Array.isArray(data?.listings))
        throw Error('Ygift · выдача недоступна');
      return ygiftQuotes(data,name);
    }catch(err){pause=Math.max(pause,Date.now()+30000);throw err;}
  }
  return {read:async name=>read(name),async current(q){
    if(q.feed!=='ygift'||q.expiresAt<=Date.now())return null;
    return (await read(q.collection,q.number)).find(r=>r.number===q.number && r.url===q.url &&
      r.currency===q.currency && r.price===q.price && r.seenAt>=q.seenAt)??null;
  }};
}
