import test from 'node:test';
import assert from 'node:assert/strict';
import {parseChatQuote, parseForwardedQuote, readChatPost, readChatQuotes} from './chat-feed.mjs';

const now=Date.parse('2026-12-01T22:00:00Z');
const seen=now-20_000, url='https://t.me/nyamcatNFT/48983';
const item='https://t.me/nft/TrappedHeart-17102';
const fixed='Продам за 17,5 тон\n'+item+'\n#тейк_сова';
const quote=(text)=>parseChatQuote(text,url,seen,now);
test('Новый канал даёт один лот даже при совпадении нескольких поисков, 429 останавливает опрос',async()=>{
  const rows=await readChatQuotes(async url=>new Response('<div class="tgme_channel_history">'+
    (url.includes('/nftconfessionn')?post('nftconfessionn',88,'WTS for 14 TON<br/>'+item):'')+'</div>'),{now});
  assert.equal(rows.length,1);
  assert.equal(rows[0].side,'ask');
  let calls=0;
  await assert.rejects(readChatQuotes(async()=>{calls++;return new Response('',{status:429});},{now}),/недоступны/);
  assert.ok(calls<=2);
});
const post=(channel,id,body,date=seen)=>'<div class="tgme_widget_message" data-post="'+channel+'/'+id+'">'+
  '<div class="tgme_widget_message_text js-message_text" dir="auto">'+body+'</div>'+
  '<time datetime="'+new Date(date).toISOString()+'"></time></div>';

test('Один подарок, цена продавца, явная цена покупателя и худший край заявленного диапазона',()=>{
  assert.deepEqual(quote(fixed),{side:'ask',source:'Telegram @nyamcatNFT',collection:'Trapped Heart',number:17102,traits:{},price:'17.5',currency:'TON',url,seenAt:seen});
  const range=quote('продам за 2500-2700 руб\nписать в лс\n(могу принять тон, тенге и грн)\n'+item);
  assert.equal(range.price,'2700');assert.equal(range.currency,'RUB');assert.equal(range.priceBasis,'upper-ask');
  const bid=quote('Куплю '+item+' за 1 200 GRAM');
  assert.equal(bid.side,'bid');assert.equal(bid.price,'1200');
  const any=quote('WTB any Plush Pepe for 2800 TON\n@buyer');
  assert.equal(any.collection,'Plush Pepe');assert.equal(any.number,null);
  assert.deepEqual(quote('WTB '+item+' for 30 TON\nМодель: Doom Scrawler (редкость 2%)\nФон: Persimmon\nSymbol: Coffee Bean').traits,
    {model:'Doom Scrawler',backdrop:'Persimmon',symbol:'Coffee Bean'});
});

test('Старые, неоднозначные и чужие числовые значения не превращаются в котировки',()=>{
  for (const body of ['Купил '+item+' за 25 TON','Куплю '+item+' от 25 TON',
    'WTS\n'+item+'\nFloor: 300 TON','Продам '+item+'\nКомиссия 2 TON',
    'Куплю любой Plush Pepe за 25 TON\nтолько фон Gold',
    'Куплю красивый Plush Pepe за 4 TON',
    'Продам за 12 TON\n'+item+'\nhttps://t.me/nft/CandyCane-14567',
    'Продам за 2 TON https://evil.example/t.me/nft/PlushPepe-234',
    'Продам за 2 TON https://example.org/?link='+item,
    'Продам за 600 рублей (если передача на мне)\nЗа 550, если передача на вас\n'+item,
    'Not buying '+item+' for 9 TON',
    'WTB '+item+'\nOld price: 99 TON\nclosed',
    'WTB '+item+' for 2 TON\nBackdrop: Red or Blue',
    'WTB '+item+' for 2 TON\nBackdrop: Red\nФон: Blue',
    'Продам за 12 TON, продано\n'+item,'Продам/обмен '+item+' за 5 TON',
    'Продам за 10 TON\nКуплю за 20 TON\n'+item]) assert.equal(quote(body),null,body);
  assert.equal(parseChatQuote(fixed,url,seen-86400000,now),null);
  assert.equal(parseChatQuote(fixed,url,now+1,now),null);
});

test('Официальные страницы Telegram, исходный номер сообщения и его дата',async()=>{
  const calls=[];
  const html='<section class="tgme_channel_history">'+post('nyamcatNFT','48981','Продам за 5 TON')+
    post('nyamcatNFT','48982','')+post('nyamcatNFT','48983','Продам за 12 TON<br/>'+
    '<a href="'+item+'">посмотреть подарок</a>')+post('nyamcatNFT','48984','Продам за 2 TON<br/>'+item,seen-86400000)+
    post('nyamcatNFT','48985','Продам за 11 TON<br/><a href="https://example.org/?url='+item+'">'+item+'</a>')+
    post('nyamcatNFT','48986','<s>Продам за 8 TON<br/>'+item+'</s>')+'</section>';
  const request=async(u,opts)=>{calls.push(u);assert.equal(opts.method,'GET');assert.ok(!opts.headers);return new Response(html);};
  const rows=await readChatQuotes(request,{now});
  assert.deepEqual(rows.map(q=>q.url),[url]);assert.equal(rows[0].number,17102);
  assert.ok(calls.every(s=>new URL(s).origin==='https://t.me'));
  assert.equal((await readChatPost(url,request,now)).price,'12');
  const count=calls.length;assert.equal(await readChatPost('https://example.org/market/10',request,now),null);assert.equal(calls.length,count);
  await assert.rejects(readChatQuotes(async()=>new Response('blocked',{status:403}),{now}),/недоступны/);
});

test('Пересылка допускает только публичное сообщение с доступным адресом и исходной датой',()=>{
  const origin={type:'channel',date:seen/1000,chat:{username:'nyamcatNFT'},message_id:48983};
  const message={caption:fixed,forward_origin:origin};
  assert.equal(parseForwardedQuote(message,now).url,url);
  assert.equal(parseForwardedQuote({...message,forward_origin:{...origin,type:'user'}},now),null);
  assert.equal(parseForwardedQuote({...message,forward_origin:{...origin,chat:{id:1234}}},now),null);
  assert.equal(parseForwardedQuote({...message,forward_origin:{...origin,date:(seen-86400000)/1000}},now),null);
});

test('gyaruNFT reads both directions and keeps the original actionable post for a recheck',async()=>{
  const searchTerms=new Set();
  const request=async url=>{
    const u=new URL(url),term=u.searchParams.get('q');
    let rows='';
    if (u.pathname.toLowerCase()==='/s/gyarunft') {
      searchTerms.add(term);
      if (term==='куплю') rows=post('gyaruNFT','21','Куплю любой Toy Bear за 12 TON');
      if (term==='продам') rows=post('gyaruNFT','22','Продам за 950 руб<br/>'+item);
      if (term===null) rows=post('gyaruNFT','23','WTS for 9 TON<br/>'+item);
    }
    if (u.pathname==='/gyaruNFT/22') rows=post('gyaruNFT','22','Продано<br/>'+item);
    return new Response('<section class="tgme_channel_history">'+rows+'</section>');
  };
  const rows=await readChatQuotes(request,{now});
  assert.deepEqual([...searchTerms].sort(),[null,'куплю','продам',['продаю','WTS','продажа'][Math.floor(now/90000)%3]].sort());
  assert.deepEqual(rows.map(q=>[q.side,q.price]),[['ask','950'],['bid','12'],['ask','9']]);
  assert.equal(await readChatPost(rows[0].url,request,now),null);
});
