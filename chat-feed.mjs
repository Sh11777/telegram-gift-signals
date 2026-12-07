// Public Telegram excerpts only; replies and private messages are never fetched.
const channels = ['nyamcatNFT', 'topicNFTcf', 'pixel_nft', 'NFTgifts_cf', 'TavernaMerchant', 'gyaruNFT', 'nftconfessionn'];
const day = 24 * 60 * 60 * 1000;
const publicPost = /^https:\/\/t\.me\/([A-Za-z][A-Za-z0-9_]{3,31})\/([1-9]\d{0,11})\/?$/i;
const giftPattern = /(?<![\p{L}\d._\/@=?&%-])(?:https?:\/\/)?t\.me\/nft\/([A-Za-z][A-Za-z0-9]{1,60})-([1-9]\d{0,8})(?![\w/-])/giu;
const money = /(?<![\d.,-])(\d{1,3}(?:[ \u00a0]\d{3})+(?:[.,]\d{1,9})?|\d+(?:[.,]\d{1,9})?)(?:\s*[-–—]\s*(\d{1,3}(?:[ \u00a0]\d{3})+(?:[.,]\d{1,9})?|\d+(?:[.,]\d{1,9})?))?[ \t]*\$?(TON|GRAM|USDT|RUB|XTR|Stars?|тон(?:а|ов|ы)?|грам(?:а|ов)?|руб(?:лей|ля|ль)?|₽|зв[её]зд(?:ы|а|у)?|⭐️?)(?![\p{L}\d])/giu;

function decode(text) {
  const entities = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (whole, entity) => {
    if (!entity.startsWith('#')) return entities[entity.toLowerCase()] ?? whole;
    const n = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2),16) : Number(entity.slice(1));
    return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
}

function giftLink(target) {
  return /^https?:\/\/t\.me\/nft\/[a-z][a-z\d]{1,60}-[1-9]\d{0,8}\/?$/i.test(target) ? target.replace(/\/$/,'') : null;
}

function messageText(html) {
  const withTargets = html.replace(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
    const target = decode(href);
    const visible = decode(label.replace(/<[^>]*>/g,''));
    const actual = giftLink(target);
    const shown = [...visible.matchAll(giftPattern)][0]?.[0];
    if (shown && (!actual || shown.replace(/^https?:\/\//i,'').toLowerCase() !== actual.replace(/^https?:\/\//i,'').toLowerCase())) return ' AMBIGUOUS_LINK ';
    return actual ? ' '+actual+' ' : label;
  });
  return decode(withTargets.replace(/<br\s*\/?>/gi,'\n').replace(/<[^>]*>/g,''));
}

function decimal(value) {
  if (/,\d{3}$/.test(value)) return null; // Could be a thousands separator.
  const normalized = value.replace(/[ \u00a0]/g,'').replace(',','.');
  return !/^0+(?:\.0+)?$/.test(normalized) ? normalized : null;
}

function currency(word) {
  if (/^(?:ton|тон)/i.test(word)) return 'TON';
  if (/^(?:gram|грам)/i.test(word)) return 'GRAM';
  if (/^(?:rub|руб|₽)/i.test(word)) return 'RUB';
  if (/^usdt$/i.test(word)) return 'USDT';
  return 'XTR';
}

function unitAmount(s) {
  const [whole,fraction=''] = s.split('.');
  return BigInt(whole) * 1_000_000_000n + BigInt(fraction.padEnd(9,'0'));
}

function unrestrictedBid(text) {
  // Accept only this complete collection-wide instruction. Any extra condition
  // can change what a buyer takes, even when the post says "any" elsewhere.
  const instruction = text.split('\n').map(l=>l.trim()).filter(l=>l && !/^@\w+$/.test(l)).join(' ');
  const m = /^(?:#?WTB|buying|куплю|покупаю)\s+(?:any|любой|любую)\s+([A-Z][A-Za-z'’ -]{1,50}?)\s+(?:for|за|по)\s+PRICE[.!]?$/iu.exec(instruction);
  return m?.[1].trim() ?? null;
}

function statedTraits(body) {
  const keys = {model:'model','модель':'model',backdrop:'backdrop','фон':'backdrop',symbol:'symbol','узор':'symbol','символ':'symbol'};
  const traits = {};
  for (const line of body.split('\n')) {
    const field = /^\s*[•-]?\s*(model|модель|backdrop|фон|symbol|узор|символ)\s*:\s*(.*?)\s*$/iu.exec(line);
    if (!field) continue;
    const key = keys[field[1].toLowerCase()];
    const name = field[2].replace(/\s*\((?:(?:rarity|редкость)\s*)?\d+(?:[.,]\d+)?%\)\s*$/iu,'').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9'’& -]{0,80}$/.test(name) || /\b(?:or|and|any|except)\b/i.test(name)) return null;
    if (traits[key] && traits[key] !== name) return null;
    traits[key] = name;
  }
  return traits;
}

export function parseChatQuote(text, url, seenAt, now = Date.now()) {
  const post = publicPost.exec(url);
  if (!post || typeof text !== 'string' || !Number.isFinite(seenAt) || seenAt > now || now-seenAt > day) return null;
  const body = text.split(/(?:^|\n)\s*(?:╰►\s*)?#тейк[^\n]*/iu,1)[0].trim();
  if (!body || /AMBIGUOUS_LINK|аукцион|розыгрыш|куплен|купил|продан|продал|выкуплен|бронь|резерв|отмен|продаж[аи]\s+закрыт|не\s+(?:прода|куплю|покупа)|\b(?:sold|auction|giveaway|withdrawn|cancelled|expired|reserved|example|bundle|pack)\b|пример|такой\s+же|похож|аналог|комплект|за\s+вс[её]|за\s+оба|обмен|(?:^|[\s(])кд(?:\s|[):])|лок\s+до|разблокир|флор|\bfloor\b/iu.test(body)) return null;
  if (/\b(?:not|no longer)\s+(?:buying|selling)|\b(?:if|previously|closed|ended|paid|sample|until)\b|если\s+(?:передач|вывод|перевод|комисси)|стар(?:ая|ой)\s+цен|последний\s+офф?ер|уже\s+наш[её]л|не\s*актуальн|до\s+(?:завтра|вечера|\d{1,2}[./:]\d{1,2})/iu.test(body)) return null;
  const buy = /(?<![\p{L}\d])(?:#?WTB|buying|куплю|покупаю|скупаю)(?![\p{L}\d])/iu.test(body);
  const sell = /(?<![\p{L}\d])(?:#?WTS|selling|for sale|продам|продаю|продажа)(?![\p{L}\d])/iu.test(body);
  if (buy === sell) return null;
  const prices = [...body.matchAll(money)];
  if (prices.length !== 1) return null;
  const [m] = prices;
  const prefix = body.slice(0,m.index);
  if (/(?:\bup to|\bfrom|(?<!\p{L})(?:от|до|около|примерно|минимум|максимум))\s*$/iu.test(prefix)) return null;
  // A number in an unrelated clause (guarantor fee, old price, rating, etc.)
  // is not the price of this gift.
  const sameLine = prefix.split('\n').pop().trim();
  if (sameLine && !/(?:price|цена|за|for|по|продам|продаю|куплю|wtb|wts)\s*[:=—–-]?\s*$/iu.test(sameLine)) return null;
  const low = decimal(m[1]), high = decimal(m[2] || m[1]);
  if (!low || !high || unitAmount(low)>unitAmount(high)) return null;
  const gifts = new Map([...body.matchAll(giftPattern)].map(g=>[g[1].toLowerCase()+'-'+g[2],g]));
  if (gifts.size>1) return null;
  const gift = gifts.values().next().value;
  const title = gift ? gift[1].replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/([A-Z])([A-Z][a-z])/g,'$1 $2') :
    buy && unrestrictedBid(prefix+'PRICE'+body.slice(m.index+m[0].length));
  const traits = statedTraits(body);
  if (!title || !traits) return null;
  const quote = {side:buy?'bid':'ask',source:'Telegram @'+post[1],collection:title,number:gift?Number(gift[2]):null,
    traits,price:buy?low:high,currency:currency(m[3]),url:'https://t.me/'+post[1]+'/'+post[2],seenAt};
  if (m[2]) {
    quote.priceRange = {low,high};
    quote.priceBasis = buy ? 'lower-bid' : 'upper-ask';
  }
  return quote;
}

export function parseForwardedQuote(message, now=Date.now()) {
  const origin = message?.forward_origin;
  if (origin?.type !== 'channel' || !origin.chat?.username || !Number.isSafeInteger(origin.message_id)) return null;
  let text = message.text || message.caption || '';
  const entities = message.text ? message.entities : message.caption_entities;
  for (const entity of entities || []) {
    if (entity.type === 'strikethrough') return null;
    if (entity.type !== 'text_link') continue;
    const label = text.slice(entity.offset,entity.offset+entity.length);
    const actual = giftLink(entity.url);
    if ([...label.matchAll(giftPattern)].length && !actual) return null;
    if (actual) text += '\n'+actual;
  }
  return parseChatQuote(text,'https://t.me/'+origin.chat.username+'/'+origin.message_id,origin.date*1000,now);
}

function parsePage(html, channel, now) {
  const results = [];
  const posts = html.split(/(?=<div\b[^>]*\bdata-post=")/i);
  for (const post of posts) {
    const id = /^<div\b[^>]*\bdata-post="([A-Za-z0-9_]+)\/(\d+)"/i.exec(post);
    if (!id || id[1].toLowerCase() !== channel.toLowerCase()) continue;
    const date = /<time\b[^>]*\bdatetime="([^"]+)"/i.exec(post)?.[1];
    const body = /<div\b[^>]*class="[^"]*\bjs-message_text\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(post)?.[1];
    if (!body || !date) continue;
    if (/<(?:s|strike|del)\b/i.test(body) || post.includes('tgme_widget_message_forwarded_from')) continue;
    const quote = parseChatQuote(messageText(body),'https://t.me/'+id[1]+'/'+id[2],Date.parse(date),now);
    if (quote) results.push(quote);
  }
  return results;
}

const pausedUntil=new WeakMap();
async function getPage(url, request) {
  if(Date.now()<(pausedUntil.get(request)??0))throw Error('Telegram · пауза после ограничения запросов');
  const response = await request(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(5000)});
  if(response.status===429){
    const retry=response.headers.get('Retry-After');
    const ms=Number.isFinite(Number(retry))?Number(retry)*1000:Date.parse(retry)-Date.now();
    pausedUntil.set(request,Date.now()+Math.max(90000,Number.isFinite(ms)?ms:0));
  }
  if (!response.ok) throw Error('Telegram HTTP '+response.status);
  return response.text();
}

export async function readChatPost(url, request=fetch, now=Date.now()) {
  const id = publicPost.exec(url);
  if (!id) return null;
  const canonical = 'https://t.me/'+id[1]+'/'+id[2];
  const html = await getPage(canonical+'?embed=1&mode=tme',request);
  return parsePage(html,id[1],now).find(q=>q.url.toLowerCase()===canonical.toLowerCase()) ?? null;
}

export async function readChatQuotes(request=fetch, {now=Date.now(),onError=()=>{}}={}) {
  const result = new Map();
  let successes = 0;
  const deadline=Date.now()+18000;
  const work=[...channels];
  async function worker(){
    while(work.length && Date.now()<deadline) {
      const channel=work.shift();
      // The unfiltered page also catches fresh WTS, selling and «продаю» posts.
      const terms = channel==='TavernaMerchant' ? [''] : ['продам','куплю',''];
      if(['nyamcatNFT','gyaruNFT','nftconfessionn'].includes(channel))
        terms.push(['продаю','WTS','продажа'][Math.floor(now/90000)%3]);
      for (const term of terms) {
        if(Date.now()>=deadline || Date.now()<(pausedUntil.get(request)??0))return;
        try {
          const url='https://t.me/s/'+channel+(term ? '?q='+encodeURIComponent(term) : '');
          const html=await getPage(url,request);
          if (!html.includes('tgme_channel_history')) throw Error('Telegram не вернул публичную ленту');
          for (const quote of parsePage(html,channel,now)) result.set(quote.url.toLowerCase(),quote);
          successes++;
        } catch (error) { onError(channel,error); }
      }
    }
  }
  await Promise.all([worker(),worker()]);
  if (!successes) throw Error('Публичные ленты объявлений Telegram недоступны.');
  return [...result.values()];
}
