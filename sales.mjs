import {collectionKey,portalAsk} from './cross-market.mjs';
import {units,display,quotedPrice,uuid} from './market.mjs';

export function saleRows(gifts,c) {
  const rows=[];
  for(const g of gifts) {
    if(!uuid(g?.collection_id) || g.bundle_id || g.fiat_purchase_in_progress ||
       !/^[0-9]{1,18}(?:\.\d{1,9})?$/.test(String(g.price)) || units(g.price)<=0n) continue;
    const col=c??{id:g.collection_id,name:g.name};
    if(typeof col.name!=='string' || !col.name.trim())continue;
    const q=portalAsk(col,g);
    if(q && q.number>0)rows.push({...q,venue:'portals',price:String(q.price)});
  }
  return rows;
}

export async function latestSales(api,cfg) {
  const data=await api('nfts/search',{status:'listed',is_owned:'false',sort_by:'listed_at desc',limit:String(cfg.lotsPerSearch)});
  if(!Array.isArray(data.results))throw Error('Portals · не удалось прочитать новые продажи');
  return saleRows(data.results);
}

export function saleBoard(current=()=>null) {
  const groups=new Map();
  let latest=[];
  function save(name,quotes) {
    const key=collectionKey(name);
    groups.set(key,quotes.filter(q=>q.side==='ask' && collectionKey(q.collection)===key));
  }
  function view(rates={},now=Date.now()) {
    const usable=q=>Number.isSafeInteger(q.number) && q.number>0 && /^https:\/\//.test(q.url) &&
      q.seenAt<=now && now-q.seenAt<300000 && (q.expiresAt==null || q.expiresAt>now) &&
      ['GRAM','TON'].includes(q.currency) && /^\d{1,18}(?:\.\d{1,9})?$/.test(String(q.price)) && units(q.price)>0n;
    const pairs=[];
    for(const [key,rows] of groups) {
      const live=rows.map(q=>q.feed==='see'?current(q):q).filter(q=>q && usable(q));
      if(!live.length){groups.delete(key);continue;}
      live.push(...latest.filter(q=>collectionKey(q.collection)===key && usable(q)));
      // Count each serial once even if multiple aggregators mirror it.
      const ids=new Map();
      for(const q of live)if(!ids.has(q.number) || ids.get(q.number).seenAt<q.seenAt)ids.set(q.number,q);
      const [a,b]=[...ids.values()].sort((x,y)=>Number(units(x.price)-units(y.price)));
      if(b)pairs.push({a,b,gap:units(b.price)-units(a.price)});
    }
    pairs.sort((x,y)=>Number(y.gap*units(x.b.price)-x.gap*units(y.b.price)));
    const fresh=latest.filter(usable);
    const lines=['🏷 Продажи · цены продавцов','Покупатель не подтверждён. Разница цен не гарантирует прибыль.'];
    const buttons=[];
    function lot(q){
      const i=buttons.length+1;
      buttons.push([{text:i+' · '+q.collection+' #'+q.number+' · '+q.source,url:q.url}]);
      return i+'. '+q.collection+' #'+q.number+' · '+q.source+' · '+quotedPrice(q.price,q.currency,rates)+' · данные '+Math.floor((now-q.seenAt)/1000)+' с назад';
    }
    if(pairs.length)lines.push('','Два самых дешёвых номера в выборке по коллекции. Свойства могут отличаться.');
    for(const {a,b,gap} of pairs.slice(0,3))lines.push(lot(a),lot(b),'Разница '+display(gap)+' GRAM','');
    const shown=new Set(pairs.slice(0,3).flatMap(({a,b})=>[a,b]).map(q=>collectionKey(q.collection)+'/'+q.number));
    const extra=fresh.filter(q=>!shown.has(collectionKey(q.collection)+'/'+q.number));
    if(extra.length)lines.push('Новые лоты Portals',...extra.slice(0,4).map(lot));
    if(!buttons.length)lines.push('Пока нет свежих цен. Проверь, запущен ли поиск.');
    if(pairs.slice(0,3).some(({a,b})=>a.feed==='see'||b.feed==='see'))lines.push('Данные https://see.tg · сверяй цену на площадке по номеру.');
    return {text:lines.join('\n'),buttons:buttons.length?buttons:undefined};
  }
  return {save,view,update(rows){latest=rows;},clear(){latest=[];groups.clear();}};
}
