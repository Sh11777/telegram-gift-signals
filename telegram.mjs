import {randomBytes} from 'node:crypto';
import {readFileSync, writeFileSync, mkdirSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {collectionLink,sleep} from './portals.mjs';

const collectionButton = id => ({text:'Коллекция в Portals',url:collectionLink(id)});
export function signalButtons(lotUrl,buyerUrl,detailsUrl,collectionId) {
  const lot={text:'Открыть лот',url:lotUrl};
  const details={text:'Расчёт и условия',url:detailsUrl};
  if (!collectionId) return [[lot,{text:'Пост покупателя',url:buyerUrl}],[details]];
  return [[lot,collectionButton(collectionId)],[{text:'Проверить заявку',url:buyerUrl},details]];
}

function telegramApi(token) {
  if (!/^\d+:[\w-]{15,}$/.test(token || '')) throw Error('Проверь токен от @BotFather.');
  return async (method, body = {}) => {
    let response;
    try {
      response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {method:'POST',
        headers:{'Content-Type':'application/json'}, body:JSON.stringify(body), redirect:'error', signal:AbortSignal.timeout(18000)});
    } catch { throw Error('Telegram: сеть или тайм-аут.'); }
    const data = await response.json().catch(() => ({}));
    if (!data.ok) throw Error('Telegram ' + method + ': HTTP ' + response.status +
      (response.status === 409 ? '. У бота уже работает другой обработчик сообщений или webhook.' : ''));
    return data.result;
  };
}
export async function pair(token, dir) {
  const tg = telegramApi(token);
  const me = await tg('getMe');
  if ((await tg('getWebhookInfo')).url) throw Error('Для уведомлений создай отдельного бота: этот уже обслуживает webhook.');
  const code = 'pair_' + randomBytes(15).toString('hex');
  console.log('Открой эту ссылку в своём Telegram и нажми «Старт» (3 минуты):\nhttps://t.me/' + me.username + '?start=' + code);
  let offset = 0;
  const end = Date.now() + 180000;
  while (Date.now() < end) {
    const updates = await tg('getUpdates',{offset,timeout:10,allowed_updates:['message']});
    for (const u of updates) {
      offset = u.update_id + 1;
      const m = u.message;
      if (m?.chat.type !== 'private' || m.from?.id !== m.chat.id || m.text !== '/start ' + code) continue;
      mkdirSync(dir,{recursive:true});
      const target = join(dir,'telegram.json');
      await tg('sendMessage',{chat_id:m.chat.id,text:'Чат привязан. После запуска сканера сюда будут приходить сигналы Portals.'});
      writeFileSync(target + '.tmp',JSON.stringify({chat:m.chat.id, bot:me.id, username:me.username}),{mode:0o600});
      renameSync(target + '.tmp',target);
      console.log('Личные уведомления привязаны к @' + me.username + '.');
      return;
    }
  }
  throw Error('Время привязки истекло. Повтори start.cmd telegram.');
}
export async function personalBot(token, dir) {
  if (!token) return null;
  const tg = telegramApi(token);
  let target;
  try { target = JSON.parse(readFileSync(join(dir,'telegram.json'),'utf8')); }
  catch { throw Error('Для Telegram сначала выполни start.cmd telegram.'); }
  const me = await tg('getMe');
  if (me.id !== target.bot) throw Error('Токен сменился. Повтори start.cmd telegram.');
  const send = (text, buttons) => tg('sendMessage',{chat_id:target.chat,text,
    link_preview_options:{is_disabled:true}, ...(buttons ? {reply_markup:{inline_keyboard:buttons}} : {})});
  const sendCheck = reply => send(reply.text,reply.collectionId ? [[collectionButton(reply.collectionId)]] : undefined);
  return {send, username:me.username, async listen(check, running, status, liveBid, importPost, details) {
    let offset = 0;
    while (running()) {
      try {
        const updates = await tg('getUpdates',{offset,timeout:8,allowed_updates:['message']});
        for (const u of updates) {
          offset = u.update_id+1;
          const m = u.message;
          if (m?.chat.type !== 'private' || m.chat.id !== target.chat || m.from?.id !== target.chat) continue;
          const text = (m.text || '').trim();
          if (m.forward_origin || /^https:\/\/t\.me\/[a-z\d_]+\/\d+\/?$/i.test(text)) {
            await send(await importPost(m));
            continue;
          }
          const bid=/^\/start bid_([\w-]{44})$/.exec(text);
          if (bid) {
            let result;
            try { result=await liveBid(bid[1]); }
            catch { result={text:'Сейчас не удалось проверить заявку в Portals. Попробуй ещё раз.'}; }
            await sendCheck(result);
            continue;
          }
          const detail=/^\/start details_([0-9a-f]{20})$/.exec(text);
          if (detail) {
            await send(details(detail[1]));
            continue;
          }
          const command = /^\/(start|status)(?:@(\w+))?$/i.exec(text);
          if (command && (!command[2] || command[2].toLowerCase() === me.username.toLowerCase())) {
            const welcome = command[1].toLowerCase() === 'start'
              ? 'Чат подключён. Сюда придут сигналы. Команда /status покажет последнюю проверку.\n\n' : '';
            await send(welcome + status());
            console.log('Telegram · ответ на /' + command[1].toLowerCase() + ' доставлен.');
            continue;
          }
          const match = /^\/start check_([0-9a-f]{12})$/.exec(text);
          if (match) {
            let result;
            try { result = await check(match[1]); }
            catch (e) { result = {text:'Не удалось обновить рынок. ' + e.message}; }
            await sendCheck(result);
          }
        }
      } catch (e) { console.error(e.message); await sleep(5000); }
    }
  }};
}
