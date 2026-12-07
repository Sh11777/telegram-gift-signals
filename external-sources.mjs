import {readMarketQuotes,readFragmentCollection,readBubbleCollection} from './public-market.mjs';
import {readChatQuotes} from './chat-feed.mjs';
import {collectionKey,compareQuotes,portalBidQuote} from './cross-market.mjs';
import {swiftMarket} from './swift.mjs';
import {telegramMarket} from './telegram-market.mjs';
import {groupReader} from './group-reader.mjs';
import {getgemsOnchain} from './getgems-onchain.mjs';
import {units} from './market.mjs';
import {ygiftMarket} from './ygift.mjs';

const tonCounts=rows=>['Getgems','Marketapp'].map(name=>name+' '+rows.filter(q=>q.venue===name.toLowerCase()).length).join(', ');

// Old bids only prioritize work. crossForCollection fetches live orders before emitting a match.
export function liveCandidates() {
  const books=new Map(), attempted=new Map();
  return {
    remember(c,orders,fee,now=Date.now()){
      books.set(collectionKey(c.name),{c,orders,at:now,bids:orders.map(o=>portalBidQuote(c,o,fee,null,now))});
    },
    next(rows,cfg,rates,seen,now=Date.now()){
      for(const [key,b] of books) if(now-b.at>1800000)books.delete(key);
      for(const [key,end] of attempted) if(now>=end)attempted.delete(key);
      const candidates=new Map();
      for(const q of rows){
        const b=books.get(collectionKey(q.collection));
        if(!b || q.expiresAt<=now || seen(q))continue;
        const id=[q.venue,q.url,q.seenAt,q.price].join('|');
        if(attempted.has(id))continue;
        // Bids are sorted by amount. Only rank plausible pairs here, never alert from cache.
        for(const bid of b.bids){
          const pair=compareQuotes(q,{...bid,seenAt:now},cfg,rates,now);
          if(!pair)continue;
          const group=candidates.get(b)??{c:b.c,bids:b.orders,quotes:[],ids:[],best:0n};
          group.quotes.push(q);
          group.ids.push([id,q.expiresAt]);
          const room=units(pair.room);
          if(room>group.best)group.best=room;
          candidates.set(b,group);
          break;
        }
      }
      const top=[...candidates.values()].sort((x,y)=>Number(y.best-x.best))[0];
      if(!top)return;
      for(const [id,end] of top.ids)attempted.set(id,end);
      return {c:top.c,bids:top.bids,quotes:top.quotes};
    },
    clear(){books.clear();attempted.clear();},
  };
}

export function externalSources() {
  const swift=process.env.GIFT_SWIFT_KEY ? swiftMarket(process.env.GIFT_SWIFT_KEY) : null;
  const native=telegramMarket(), groups=groupReader();
  const onchain=getgemsOnchain();
  const ygift=ygiftMarket();
  const feeds = [
    {name:'Fragment',read:readMarketQuotes,rows:[]},
    {name:'Продажи TON',read:onchain.read,rows:[],ton:true},
    {name:'публичные Telegram-объявления',read:readChatQuotes,rows:[]},
  ];
  if (groups.enabled) feeds.push({name:'Три OTC-чата',read:groups.read,rows:[]});
  const submitted = new Map(), collectionStatus = new Map(), pendingNames = new Map(), knownPosts = new Map();
  let next = 0;
  function notice(q) {
    const fingerprint = [q.side,q.price,q.currency,q.number].join('/');
    if (knownPosts.get(q.url)?.fingerprint !== fingerprint) pendingNames.set(collectionKey(q.collection),q.collection);
    knownPosts.set(q.url,{fingerprint,at:q.seenAt});
  }
  const add = q => { if (Date.now()-q.seenAt<86400000) { submitted.set(q.url,q); notice(q); } };
  const live=liveCandidates();
  return {add,pendingNames,remember:live.remember,
    candidate:(cfg,rates,seen)=>live.next([...native.list(),...feeds.flatMap(f=>f.rows)
      .filter(q=>q.feed==='ton-sale').map(q=>({...q,expiresAt:q.seenAt+90000}))],cfg,rates,seen),
    close(){native.close();groups.close();},pause(){native.close();groups.close();live.clear();next=0;},
    status() {
      return [...feeds.map(f=>f.name+' — '+(f.error?'ошибка чтения':!f.at?'ожидает чтения':f.ton?tonCounts(f.rows):f.rows.length+' котировок')),
        'Данные https://see.tg — '+native.status(),
        'OTC-чаты — '+groups.status(),
        'Sales Tracker — ручной поиск: https://salestracker.tg/deals',
        ...(swift?[]:['Swift · покупатели MRKT/Getgems и лоты Marketapp/MRKT/Getgems — нужен ключ Swift']),
        ...[...collectionStatus].map(([name,value])=>name+' — '+value)].join('; ');
    },
    async refresh(portalNames) {
      native.connect();
      if (Date.now()<next) return;
      next=Date.now()+90000;
      for (const [url,q] of submitted) if (Date.now()-q.seenAt>86400000) submitted.delete(url);
      for (const [url,entry] of knownPosts) if (Date.now()-entry.at>86400000) knownPosts.delete(url);
      await Promise.all(feeds.map(async f=>{
        try {
          f.rows=await f.read();
          if(f.ton)console.log('Продажи TON · '+tonCounts(f.rows));
          for (const q of f.rows) if (q.source.startsWith('Telegram @') || q.feed==='ton-sale') {
            notice(q);
            if (!portalNames.has(collectionKey(q.collection))) pendingNames.set(collectionKey(q.collection),q.collection);
          }
          f.at=Date.now(); f.error=null;
          console.log(f.name+' · предложений продажи '+f.rows.filter(q=>q.side==='ask').length+
            ', заявок покупки '+f.rows.filter(q=>q.side==='bid').length);
        } catch (e) {
          f.error=e.message; f.rows=[];
          console.error(f.name+' · источник недоступен: '+f.error);
        }
      }));
      for (const q of submitted.values()) if (!portalNames.has(collectionKey(q.collection))) pendingNames.set(collectionKey(q.collection),q.collection);
      console.log('Лента see.tg · '+native.status());
    },
    async forCollection(name) {
      const local = await Promise.all([
        ['Fragment по коллекции',readFragmentCollection],
        ['Bubble по коллекции',readBubbleCollection],
        ['Ygift · свежие лоты Telegram',ygift.read],
      ].map(async ([provider,read])=>{
        try {
          const rows=await read(name);
          collectionStatus.set(provider,name+', лотов '+rows.length);
          return rows;
        } catch (e) {
          collectionStatus.set(provider,'ошибка чтения');
          console.error(provider+' · '+e.message); return [];
        }
      }));
      const quotes=[...feeds.flatMap(f=>f.rows),...submitted.values(),...local.flat(),
        ...native.list().filter(q=>collectionKey(q.collection)===collectionKey(name))];
      if (swift) {
        for (const kind of ['book','lots']) {
          const label=kind==='book'?'Swift · заявки MRKT/Getgems':'Swift · лоты MRKT/Getgems/Marketapp';
          try {
            const result=await swift[kind](name);
            const rows=kind==='book'?result.rows:result;
            collectionStatus.set(label,name+' · '+rows.length+(result.partial?' (часть выдачи)':''));
            quotes.push(...rows);
          } catch(e) {collectionStatus.set(label,e.message);}
        }
      }
      return quotes;
    },
    checker() {
      const books=new Map(), checkedNfts=new Map(), bubble=new Map(), checkedYgift=new Map();
      return async q=>{
        if(q.feed==='ygift'){
          if(!checkedYgift.has(q.url))checkedYgift.set(q.url,ygift.current(q));
          const fresh=await checkedYgift.get(q.url);
          return fresh && !native.conflicts(fresh)?fresh:null;
        }
        if (q.feed==='ton-sale') {
          if (!checkedNfts.has(q.id)) checkedNfts.set(q.id,onchain.current(q));
          return checkedNfts.get(q.id);
        }
        if(q.feed==='group') return groups.current(q);
        if(q.feed==='see') return native.current(q);
        if(q.source.startsWith('Bubble')) {
          if(!bubble.has(q.collection)) bubble.set(q.collection,readBubbleCollection(q.collection));
          return (await bubble.get(q.collection)).find(a=>a.url===q.url && a.number===q.number && a.venue===q.venue) ?? null;
        }
        if(q.feed!=='swift') return q;
        if(q.side==='ask') return (await swift.lots(q.collection,q.number)).find(a=>a.venue===q.venue && a.number===q.number && a.url===q.url) ?? null;
        if(!books.has(q.collection)) books.set(q.collection,swift.book(q.collection));
        return (await books.get(q.collection)).rows.find(b=>b.venue===q.venue && b.id===q.id) ?? null;
      };
    },
  };
}
