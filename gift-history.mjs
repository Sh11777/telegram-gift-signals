import {collectionKey} from './cross-market.mjs';

export function eventGiftKey(e) {
  let name, number, fallback;
  if (e.type === 'signal' && e.signal) {
    name = e.collection || e.signal.name;
    number = e.signal.number;
    fallback = e.signal.giftId;
  } else if (e.type === 'lead') {
    ({collection:name, number, askUrl:fallback} = e);
    if (!name || !number) {
      const legacy = /^Предварительная связка · (.+) #(\d+)\r?$/m.exec(e.text || '');
      if (legacy) [, name, number] = legacy;
    }
  }
  return name && /^[1-9]\d*$/.test(String(number)) ? collectionKey(name) + '/' + number : fallback;
}

export function giftNotifications(record) {
  const seen = new Set(), legacySignals = new Map();
  return {
    has(key) { return seen.has(key); },
    restore(e) {
      if (e.type === 'notice-reserved') seen.add(e.giftKey);
      else if (e.type === 'notice-released') seen.delete(e.giftKey);
      else if (e.type === 'lead' && e.notify === undefined) {
        // Old watch-mode Portals leads linked to the personal bot; CLI runs linked to the collection.
        if (!/^https:\/\/t\.me\/portals\/market\?startapp=collection-/.test(e.bidUrl || '')) {
          const key = eventGiftKey(e);
          if (key) seen.add(key);
        }
      } else if (e.type === 'signal' && e.notify !== false && !e.giftKey) {
        legacySignals.set(e.code, eventGiftKey(e));
      } else if (e.type === 'sent') {
        const key = e.giftKey || legacySignals.get(e.code);
        if (key) seen.add(key);
        legacySignals.delete(e.code);
      }
    },
    async send(key, deliver) {
      if (!key || seen.has(key)) return false;
      // Telegram cannot confirm whether a timed-out send arrived. Reserve before the request.
      record('notice-reserved', {giftKey:key});
      seen.add(key);
      try { await deliver(); }
      catch (error) {
        if (error.telegramRejected) {
          record('notice-released', {giftKey:key});
          seen.delete(key);
        }
        throw error;
      }
      return true;
    },
  };
}
