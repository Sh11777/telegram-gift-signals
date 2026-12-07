import {randomBytes} from 'node:crypto';
import {readFileSync, writeFileSync, mkdirSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {collectionLink,sleep} from './portals.mjs';

const collectionButton = id => ({text:'Коллекция в Portals',url:collectionLink(id)});
const statsButton = '📊 Статистика';
const startButton = '▶️ Запустить', stopButton = '⏹ Остановить', statusButton = 'ℹ️ Статус';
const salesButton='🏷 Продажи';
const keyboard = {keyboard:[[{text:startButton},{text:stopButton}],[{text:statsButton},{text:statusButton}],[{text:salesButton}]],resize_keyboard:true,is_persistent:true};
const commands = [
  {command:'start',description:'Запустить поиск подарков'},
  {command:'stop',description:'Остановить поиск; бот останется на связи'},
  {command:'stats',description:statsButton},
  {command:'status',description:'Состояние сканера'},
  {command:'sales',description:'Новые лоты и сравнение цен продавцов'},
];
export function signalButtons(lotUrl,{collectionId,buyerUrl,buyerLabel}) {
  const lot={text:lotUrl.startsWith('https://t.me/nft/')?'Карточка подарка':'Открыть лот',url:lotUrl};
  const buyer=collectionId ? collectionButton(collectionId) : {text:buyerLabel||'Пост покупателя',url:buyerUrl};
  return [[lot,buyer]];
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
    if (!data.ok) throw Object.assign(Error('Telegram ' + method + ': HTTP ' + response.status +
      (response.status === 409 ? '. У бота уже работает другой обработчик сообщений или webhook.' : '')),
      {telegramRejected:data.ok === false && data.error_code >= 400 && data.error_code < 500});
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
    link_preview_options:{is_disabled:true},reply_markup:buttons ? {inline_keyboard:buttons} : keyboard});
  const sendCheck = reply => send(reply.text,reply.collectionId ? [[collectionButton(reply.collectionId)]] : undefined);
  return {send, username:me.username, async listen(check, running, status, liveBid, importPost, details, statistics, controls, sales) {
    let offset = 0;
    let nextMenuAttempt = 0;
    while (running()) {
      try {
        if (Date.now() >= nextMenuAttempt) {
          nextMenuAttempt = Date.now() + 60000;
          try {
            await tg('setMyCommands',{scope:{type:'chat',chat_id:target.chat},commands});
            await tg('setChatMenuButton',{chat_id:target.chat,menu_button:{type:'commands'}});
            const noticeFile=join(dir,'telegram-controls-v1.json');
            let announced=false;
            try { announced=JSON.parse(readFileSync(noticeFile,'utf8')).bot===me.id; } catch {}
            if(!announced) {
              await send('Управление поиском готово.\n\n▶️ Запустить — начать поиск подарков.\n⏹ Остановить — остановить поиск, оставив бота на связи.\n\nКомпьютер должен быть включён, с интернетом и без режима сна.\n\n'+status());
              writeFileSync(noticeFile,JSON.stringify({bot:me.id,at:Date.now()}),{mode:0o600});
            }
            nextMenuAttempt = Infinity;
            console.log('Telegram · кнопки запуска и остановки включены.');
          } catch (e) { console.error('Меню Telegram: ' + e.message); }
        }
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
          const list=/^\/sales(?:@(\w+))?$/i.exec(text);
          if(text===salesButton || (list && (!list[1] || list[1].toLowerCase()===me.username.toLowerCase()))){
            const reply=sales();
            await send(reply.text,reply.buttons);
            continue;
          }
          const entry = /^\/stats(?:@(\w+))?$/i.exec(text);
          if (text === statsButton || (entry && (!entry[1] || entry[1].toLowerCase() === me.username.toLowerCase()))) {
            await send(await statistics());
            continue;
          }
          const command = /^\/(start|stop|status)(?:@(\w+))?$/i.exec(text);
          const action=text===startButton?'start':text===stopButton?'stop':text===statusButton?'status':
            command && (!command[2] || command[2].toLowerCase() === me.username.toLowerCase())?command[1].toLowerCase():null;
          if (action) {
            if(action==='start') await controls.start();
            if(action==='stop') await controls.stop();
            const welcome=action==='start'?'Чат подключён. Поиск запущен.\n\n':
              action==='stop'?'Поиск остановлен. Бот остаётся на связи — нажми «▶️ Запустить», чтобы продолжить.\n\n':'';
            await send(welcome + status());
            console.log('Telegram · ответ на /' + action + ' доставлен.');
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
