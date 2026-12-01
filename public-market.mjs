const origin = 'https://fragment.com';
const itemPath = /^\/gift\/([a-z0-9]+)-([1-9]\d*)$/;
const slugFor = name => name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g,'');

function decodeText(value) {
  const entities = {amp:'&', quot:'"', apos:"'", nbsp:' ', rsquo:'’', lsquo:'‘'};
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi,(entity, name) => {
    if (!name.startsWith('#')) return entities[name.toLowerCase()] ?? entity;
    const number = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2),16) : Number(name.slice(1));
    return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : entity;
  }).trim();
}

function amount(text) {
  if (!text || !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,9})?$/.test(text.trim())) return null;
  const decimal = text.trim().replaceAll(',','');
  return /[1-9]/.test(decimal) ? decimal : null;
}

async function page(url, request, allowNotFound = false) {
  const response = await request(url,{method:'GET', redirect:'error', signal:AbortSignal.timeout(10000),
    headers:{Accept:'text/html','Accept-Language':'en','User-Agent':'GiftSignals/1.0'}});
  if (allowNotFound && response.status === 404) return null;
  if (!response.ok) throw Error(new URL(url).hostname + ' HTTP ' + response.status);
  return response.text();
}

function catalogQuotes(html, seenAt) {
  if (!html.includes('tm-catalog-grid') && !html.includes('tm-no-found')) {
    throw Error('Fragment: не распознана страница выставленных подарков.');
  }
  const rows = [];
  for (const card of html.matchAll(/<a\b[^>]*\bhref="(\/gift\/[a-z\d]+-[1-9]\d*)(?:\?[^"]*)?"[^>]*\bclass="tm-grid-item"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const [,path,body] = card;
    if (!/<div class="tm-grid-item-status tm-status-avail">\s*For sale\s*<\/div>/i.test(body)) continue;
    const title = body.match(/<span class="item-name">([^<>]+)<\/span>/i);
    const serial = body.match(/<span class="item-num">(?:&nbsp;|\s)*#(\d+)<\/span>/i);
    const price = amount(body.match(/<div class="tm-grid-item-value tm-value icon-before icon-ton">([^<>]+)<\/div>/i)?.[1]);
    const number = Number(serial?.[1]);
    if (!title || !price || !Number.isSafeInteger(number) || String(number) !== itemPath.exec(path)?.[2]) continue;
    rows.push({side:'ask',source:'Fragment',venue:'fragment',collection:decodeText(title[1]),number,
      traits:{},price,currency:'GRAM',url:origin + path,seenAt});
  }
  return rows;
}

export async function readMarketQuotes(request = fetch) {
  const quotes = new Map();
  let pages = 0, lastError;
  for (const sort of ['price_asc','listed']) {
    try {
      const html = await page(origin + '/gifts?filter=sale&sort=' + sort, request);
      for (const quote of catalogQuotes(html,Date.now())) quotes.set(quote.url,quote);
      pages++;
    } catch (e) {
      lastError=e;
      console.error('Fragment · витрина '+sort+': '+e.message);
    }
  }
  if (!pages) throw lastError;
  return [...quotes.values()];
}

export async function readFragmentCollection(collectionName, request = fetch) {
  const slug = slugFor(collectionName);
  if (!slug) return [];
  const html = await page(origin + '/gifts/' + slug + '?filter=sale&sort=price_asc',request,true);
  if (html === null) return [];
  const quotes = catalogQuotes(html,Date.now());
  return quotes.filter(quote => slugFor(quote.collection) === slug);
}

// Only the item's buy-now button confirms the current ask. The page also contains historical sales.
export async function readFragmentGift(quote, request = fetch) {
  const url = new URL(quote.url);
  const path = itemPath.exec(url.pathname);
  if (quote.source !== 'Fragment' || quote.side !== 'ask' || url.href !== origin + url.pathname ||
      !path || Number(path[2]) !== quote.number) return null;
  const html = await page(url.href,request);
  if (!/<span class="tm-section-header-status tm-status-avail">\s*For sale\s*<\/span>/i.test(html)) return null;
  const title = html.match(/<span class="tm-section-header-title">([^<>]+) #(\d+)<\/span>/i);
  const price = amount(html.match(/<button\b[^>]*\bclass="[^"]*\bjs-buy-now-btn\b[^"]*"[^>]*\bdata-bid-amount="([^"]+)"/i)?.[1]);
  if (!title || decodeText(title[1]) !== quote.collection || title[2] !== path[2] || !price) return null;
  const traits = {};
  for (const [,row] of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const label = row.match(/<div class="table-cell">(Model|Backdrop|Symbol)<\/div>/i);
    const value = row.match(/<a\b[^>]*class="table-cell-value-link"[^>]*>([^<>]+)<\/a>/i);
    if (label && value) traits[label[1].toLowerCase()] = decodeText(value[1]);
  }
  return {...quote,traits,price,seenAt:Date.now()};
}

const bubbleVenues = new Map([
  ['MRKT','mrkt'],['Bubble','bubble'],['Portals','portals'],['Getgems','getgems'],
  ['On-chain (TON)','onchain'],['Telegram market','telegram'],['Telegram','telegram'],
  ['telegram_onchain','telegram_onchain'],['Laffka','laffka'],['Fragment','fragment'],
]);

export async function readBubbleCollection(collectionName, request = fetch) {
  const slug = slugFor(collectionName);
  if (!slug) return [];
  const html = await page('https://bubble.gifts/en/gift-prices/' + slug + '/',request,true);
  if (html === null) return [];
  const title = html.match(/<h1>([^<>]+): price and floor today<\/h1>/i);
  const updated = html.match(/Last update:\s*(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC\b/i);
  if (!title || !updated) throw Error('Bubble: отсутствует название или время обновления витрины.');
  const collection = decodeText(title[1]);
  const seenAt = Date.parse(updated[1] + 'T' + updated[2] + ':00Z');
  if (slugFor(collection) !== slug || !Number.isFinite(seenAt) || seenAt > Date.now() + 60000) return [];
  // This section contains individually buyable lots. The other tables contain floors and past sales.
  const section = html.match(/<h2\b[^>]*id="cheapest"[^>]*>Cheapest listings<\/h2>([\s\S]*?)(?=<h2\b|<\/main>)/i);
  if (!section) return [];
  const quotes = [];
  for (const [,row] of section[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = new Map();
    for (const [,label,body] of row.matchAll(/<td\b[^>]*\bdata-l="([^"]*)"[^>]*>([\s\S]*?)<\/td>/gi)) {
      cells.set(label,decodeText(body.replace(/<[^>]*>/g,'')));
    }
    const number = Number(/^#([1-9]\d*)$/.exec(cells.get('Number'))?.[1]);
    const price = amount(cells.get('Price, GRAM'));
    const listedVenue = cells.get('Marketplace');
    const venue = bubbleVenues.get(listedVenue);
    const buy = row.match(/<a\b[^>]*href="(https:\/\/t\.me\/bubbl\/app\?startapp=gift-[1-9]\d*)"[^>]*>\s*Buy\s*<\/a>/i);
    if (!buy || !venue || !Number.isSafeInteger(number) || !price) continue;
    const traits = {};
    for (const label of ['Model','Backdrop','Symbol']) {
      const value = cells.get(label);
      if (value && !/^[-–—]$/.test(value)) traits[label.toLowerCase()] = value;
    }
    quotes.push({side:'ask',source:venue === 'bubble' ? 'Bubble' : 'Bubble · ' + listedVenue,venue,collection,number,
      traits,price,currency:'GRAM',url:buy[1],seenAt});
  }
  return quotes;
}
