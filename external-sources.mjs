import {readMarketQuotes,readFragmentCollection,readBubbleCollection} from './public-market.mjs';
import {readChatQuotes} from './chat-feed.mjs';
import {collectionKey} from './cross-market.mjs';

export function externalSources() {
  const feeds = [
    {name:'Fragment',read:readMarketQuotes,rows:[]},
    {name:'публичные Telegram-объявления',read:readChatQuotes,rows:[]},
  ];
  const submitted = new Map(), collectionStatus = new Map(), pendingNames = new Map(), knownPosts = new Map();
  let next = 0;
  function notice(q) {
    const fingerprint = [q.side,q.price,q.currency,q.number].join('/');
    if (knownPosts.get(q.url)?.fingerprint !== fingerprint) pendingNames.set(collectionKey(q.collection),q.collection);
    knownPosts.set(q.url,{fingerprint,at:q.seenAt});
  }
  const add = q => { if (Date.now()-q.seenAt<86400000) { submitted.set(q.url,q); notice(q); } };
  return {add,pendingNames,
    status() {
      return [...feeds.map(f=>f.name+' — '+(f.error?'ошибка чтения':!f.at?'ожидает чтения':f.rows.length+' котировок')),
        ...[...collectionStatus].map(([name,value])=>name+' — '+value)].join('; ');
    },
    async refresh(portalNames) {
      if (Date.now()<next) return;
      next=Date.now()+90000;
      for (const [url,q] of submitted) if (Date.now()-q.seenAt>86400000) submitted.delete(url);
      for (const [url,entry] of knownPosts) if (Date.now()-entry.at>86400000) knownPosts.delete(url);
      await Promise.all(feeds.map(async f=>{
        try {
          f.rows=await f.read();
          for (const q of f.rows) if (q.source.startsWith('Telegram @')) {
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
    },
    async forCollection(name) {
      const local = await Promise.all([
        ['Fragment по коллекции',readFragmentCollection],
        ['Bubble по коллекции',readBubbleCollection],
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
      return [...feeds.flatMap(f=>f.rows),...submitted.values(),...local.flat()];
    },
  };
}
