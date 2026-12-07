import './telegram-fixture.mjs';
import {readFileSync,appendFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
const baseFetch=globalThis.fetch,dir=process.env.GIFT_DATA_DIR;
let delivered=0,held=false;
globalThis.fetch=async (url,options={})=>{
  const parsed=new URL(url);
  if(parsed.hostname==='api.telegram.org' && parsed.pathname.endsWith('/getUpdates')) {
    await wait(40);
    const queue=join(dir,'commands.jsonl');
    const messages=existsSync(queue)?readFileSync(queue,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
    const result=messages.slice(delivered); delivered=messages.length;
    return Response.json({ok:true,result});
  }
  if(parsed.hostname==='portal-market.com') {
    appendFileSync(join(dir,'market-requests.jsonl'),JSON.stringify({at:Date.now(),path:parsed.pathname})+'\n');
    if(!held){held=true;writeFileSync(join(dir,'request-pending'),'yes');await wait(700);}
  }
  return baseFetch(url,options);
};
