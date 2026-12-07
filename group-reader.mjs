import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {parseChatQuote} from './chat-feed.mjs';

export const groups=['giftsellss','DADYAGIFT','nft_birza8'];
const script=fileURLToPath(new URL('./group-reader.py',import.meta.url));

export function groupQuote(message,now=Date.now()) {
  if (!message || !groups.includes(message.group) || !Number.isSafeInteger(message.id) || message.id<=0 ||
      typeof message.text!=='string') return null;
  const q=parseChatQuote(message.text,'https://t.me/'+message.group+'/'+message.id,message.at,now);
  return q?{...q,feed:'group'}:null;
}

export function groupReader() {
  let proc,serial=0;
  const pending=new Map(),session=process.env.GIFT_GROUP_SESSION,python=process.env.GIFT_GROUP_PYTHON;
  let status='нужна команда start.cmd groups';
  function start() {
    if (proc) return;
    const child=proc=spawn(python,['-u',script,'read'],{windowsHide:true,stdio:['pipe','pipe','ignore'],
      env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1',GIFT_PORTALS_KEY:'',GIFT_TELEGRAM_TOKEN:'',GIFT_SWIFT_KEY:''}});
    createInterface({input:child.stdout}).on('line',line=>{
      let r;try {r=JSON.parse(line);}catch{return;}
      const callback=pending.get(r.id);if(callback) callback(r);
    });
    const closed=()=>{if(proc!==child)return;proc=null;status='ошибка сеанса Telegram';
      for (const callback of [...pending.values()]) callback({error:status});};
    child.on('error',closed);child.on('close',closed);child.stdin.on('error',closed);
  }
  async function call(args) {
    start();
    const id=++serial;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);proc?.kill();reject(Error('истекло время чтения чатов'));},35000);
      pending.set(id,r=>{clearTimeout(timer);pending.delete(id);if(r.error)reject(Error(r.error));else resolve(r);});
      proc.stdin.write(JSON.stringify({id,...args})+'\n');
    });
  }
  return {enabled:!!(session && python),status:()=>status,close(){proc?.kill();},
    async read(){
      const r=await call({groups});
      status=groups.map(g=>g+' '+(r.errors?.[g]||'доступен')).join(', ');
      return r.messages.map(m=>groupQuote(m)).filter(Boolean);
    },
    async current(q){
      const url=new URL(q.url),[,group,n]=url.pathname.split('/');
      if (!groups.includes(group)) return null;
      const r=await call({groups:[group],post:Number(n)});
      return groupQuote(r.messages[0]);
    }};
}
