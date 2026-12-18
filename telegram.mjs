import {randomBytes} from 'node:crypto';
import {readFileSync, writeFileSync, mkdirSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {collectionLink,sleep} from './portals.mjs';

const collectionButton = id => ({text:'Коллекция в Portals',url:collectionLink(id)});
const statsButton = '📊 Статистика';
const portfolioButton = '💼 Баланс и сделки';
const startButton = '▶️ Запустить', stopButton = '⏹ Остановить', statusButton = 'ℹ️ Статус';
const unsubscribeButton = '🔕 Отключить уведомления';
const keyboard = {keyboard:[[{text:startButton},{text:stopButton}],[{text:statsButton},{text:statusButton}],[{text:portfolioButton}]],resize_keyboard:true,is_persistent:true};
const publicKeyboard = {keyboard:[[{text:unsubscribeButton}]],resize_keyboard:true,is_persistent:true};
const publicCommands = [
  {command:'start',description:'Подписаться на общие сигналы'},
  {command:'stop',description:'Отключить сигналы'},
  {command:'status',description:'Проверить подписку'},
];
const commands = [
  {command:'start',description:'Запустить поиск подарков'},
  {command:'stop',description:'Остановить поиск; бот останется на связи'},
  {command:'stats',description:statsButton},
  {command:'portfolio',description:'Балансы, позиции и сделки за сегодня'},
  {command:'status',description:'Состояние сканера'},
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
      {telegramRejected:data.ok === false && data.error_code >= 400 && data.error_code < 500,
        telegramCode:data.error_code,retryAfter:data.parameters?.retry_after});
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
export async function personalBot(token, dir, {appUrl}={}) {
  if (!token) return null;
  const tg = telegramApi(token);
  let target;
  try { target = JSON.parse(readFileSync(join(dir,'telegram.json'),'utf8')); }
  catch { throw Error('Для Telegram сначала выполни start.cmd telegram.'); }
  const me = await tg('getMe');
  if (me.id !== target.bot) throw Error('Токен сменился. Повтори start.cmd telegram.');
  const subscribersFile=join(dir,'telegram-subscribers.json');
  const subscribers=new Set([target.chat]);
  try {
    const saved=JSON.parse(readFileSync(subscribersFile,'utf8'));
    if(saved.bot===me.id && Array.isArray(saved.chats)) {
      for(const chat of saved.chats) if(Number.isSafeInteger(chat) && chat>0) subscribers.add(chat);
    }
  } catch {}
  const saveSubscribers=()=>{
    const tmp=subscribersFile+'.tmp';
    writeFileSync(tmp,JSON.stringify({bot:me.id,chats:[...subscribers]}),{mode:0o600});
    renameSync(tmp,subscribersFile);
  };
  saveSubscribers();
  const sendChat=(chat,text,buttons,markup)=>tg('sendMessage',{chat_id:chat,text,
    link_preview_options:{is_disabled:true},reply_markup:buttons ? {inline_keyboard:buttons} : markup});
  const sendOwner=(text,buttons)=>sendChat(target.chat,text,buttons,keyboard);
  const appButton=appUrl ? [[{text:'Открыть Mini App',web_app:{url:appUrl}}]] : undefined;
  const ownerCommands=appButton ? [...commands,{command:'app',description:'Открыть балансы и статистику в Mini App'}] : commands;
  const sendCheck=reply=>sendOwner(reply.text,reply.collectionId ? [[collectionButton(reply.collectionId)]] : undefined);
  const send=async(text,buttons)=>{
    let delivered=0,lastError;
    const chats=[...subscribers];
    for(let i=0;i<chats.length;i++) {
      const chat=chats[i];
      for(let attempt=0;attempt<3;attempt++) {
        try {
          await sendChat(chat,text,buttons,chat===target.chat ? keyboard : publicKeyboard);
          delivered++;
          break;
        } catch(e) {
          lastError=e;
          if(e.telegramCode===429 && Number.isFinite(e.retryAfter) && attempt<2) {
            await sleep((e.retryAfter+0.1)*1000);
            continue;
          }
          if(e.telegramCode===403 || /chat not found/i.test(e.message)) {
            subscribers.delete(chat);
            saveSubscribers();
          } else console.error('Уведомление Telegram не доставлено одному подписчику: '+e.message);
          break;
        }
      }
      if(i<chats.length-1) await sleep(40);
    }
    if(!delivered) throw lastError || Error('Нет активных подписчиков Telegram.');
    return delivered;
  };
  const addSubscriber=chat=>{
    const added=!subscribers.has(chat);
    subscribers.add(chat);
    if(added)saveSubscribers();
    return added;
  };
  const removeSubscriber=chat=>{
    const removed=subscribers.delete(chat);
    if(removed)saveSubscribers();
    return removed;
  };
  return {send, sendOwner, username:me.username, async listen(check, running, status, liveBid, importPost, details, statistics, controls, portfolio) {
    let offset = 0;
    let nextMenuAttempt = 0;
    while (running()) {
      try {
        if (Date.now() >= nextMenuAttempt) {
          nextMenuAttempt = Date.now() + 60000;
          try {
            await tg('setMyCommands',{commands:publicCommands});
            await tg('setMyCommands',{scope:{type:'chat',chat_id:target.chat},commands:ownerCommands});
            await tg('setChatMenuButton',{chat_id:target.chat,menu_button:{type:'commands'}});
            const noticeFile=join(dir,'telegram-controls-v1.json');
            let announced=false;
            try { announced=JSON.parse(readFileSync(noticeFile,'utf8')).bot===me.id; } catch {}
            if(!announced) {
              await sendOwner('Управление поиском готово.\n\n▶️ Запустить — начать поиск подарков.\n⏹ Остановить — остановить поиск, оставив бота на связи.\n\nКомпьютер должен быть включён, с интернетом и без режима сна.\n\n'+status());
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
          if (m?.chat.type !== 'private' || m.from?.id !== m.chat.id) continue;
          const text = (m.text || '').trim();
          const command = /^\/(start|stop|status|stats)(?:@(\w+))?(?:\s+\S+)?$/i.exec(text);
          if(m.chat.id!==target.chat) {
            if((!command && text!==unsubscribeButton) || (command?.[2] && command[2].toLowerCase()!==me.username.toLowerCase())) continue;
            const action=text===unsubscribeButton?'stop':command[1].toLowerCase();
            if(action==='start') {
              const added=addSubscriber(m.chat.id);
              await sendChat(m.chat.id,added
                ? 'Подписка включена. Буду присылать общие сигналы о подарках, когда сканер владельца работает. Чтобы отключить уведомления, отправь /stop.'
                : 'Ты уже подписан на общие сигналы. Чтобы отключить уведомления, отправь /stop.',undefined,publicKeyboard);
            } else if(action==='stop') {
              removeSubscriber(m.chat.id);
              await sendChat(m.chat.id,'Подписка отключена. Чтобы получать сигналы снова, отправь /start.',undefined,{remove_keyboard:true});
            } else if(action==='status') {
              await sendChat(m.chat.id,subscribers.has(m.chat.id)
                ? 'Подписка включена. Сигналы приходят, когда владелец запускает сканер.'
                : 'Подписка выключена. Отправь /start, чтобы получать общие сигналы.');
            } else if(action==='stats') {
              await sendChat(m.chat.id,'Статистика доступна только владельцу бота.');
            }
            continue;
          }
          const portfolioCommand = /^\/portfolio(?:@(\w+))?(?:\s+([1-9]\d{0,5}))?$/i.exec(text);
          const appCommand = /^\/app(?:@(\w+))?$/i.exec(text);
          if (appCommand && (!appCommand[1] || appCommand[1].toLowerCase()===me.username.toLowerCase())) {
            await sendOwner(appButton ? 'Балансы, сделки и наблюдения за рынком.' :
              'Mini App ещё не подключено. В чате доступна команда /portfolio.',appButton);
            continue;
          }
          if (portfolio && (text===portfolioButton || (portfolioCommand &&
              (!portfolioCommand[1] || portfolioCommand[1].toLowerCase()===me.username.toLowerCase())))) {
            try { await sendOwner(await portfolio(Number(portfolioCommand?.[2] ?? 1)),appButton); }
            catch { await sendOwner('Сейчас не удалось собрать балансы и сделки. Попробуй ещё раз.'); }
            continue;
          }
          if (m.forward_origin || /^https:\/\/t\.me\/[a-z\d_]+\/\d+\/?$/i.test(text)) {
            await sendOwner(await importPost(m));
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
            await sendOwner(details(detail[1]));
            continue;
          }
          const entry = /^\/stats(?:@(\w+))?$/i.exec(text);
          if (text === statsButton || (entry && (!entry[1] || entry[1].toLowerCase() === me.username.toLowerCase()))) {
            await sendOwner(await statistics());
            continue;
          }
          const ownerCommand = /^\/(start|stop|status)(?:@(\w+))?$/i.exec(text);
          const action=text===startButton?'start':text===stopButton?'stop':text===statusButton?'status':
            ownerCommand && (!ownerCommand[2] || ownerCommand[2].toLowerCase() === me.username.toLowerCase())?ownerCommand[1].toLowerCase():null;
          if (action) {
            if(action==='start') await controls.start();
            if(action==='stop') await controls.stop();
            const welcome=action==='start'?'Чат подключён. Поиск запущен.\n\n':
              action==='stop'?'Поиск остановлен. Бот остаётся на связи — нажми «▶️ Запустить», чтобы продолжить.\n\n':'';
            await sendOwner(welcome + status());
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

