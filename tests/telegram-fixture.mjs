import {demoApi} from '../demo.mjs';
import {readFileSync,appendFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
const dir=process.env.GIFT_DATA_DIR;
globalThis.WebSocket=undefined;
let checkAnswered=false, paired=false, commandsSent=false, leadChecked=false;
globalThis.fetch=async (url, opts={})=>{
  const u=new URL(url);
  if(u.hostname==='ygift.app')return Response.json({id:JSON.parse(opts.body).id,result:{structuredContent:{collection:'Test Gift',listings:[]}}});
  if(u.hostname==='portal-market.com' && opts.method==='GET'){
    if(u.pathname==='/partners/users/wallets/') return Response.json({balance:'25',frozen_funds:'3'});
    const res=await demoApi(u.pathname.replace('/partners/',''),Object.fromEntries(u.searchParams));
    if(res.collections) res.collections[0].name='Test Gift';
    return Response.json(res);
  }
  if(u.hostname==='bubble.gifts'){
    const time=new Date().toISOString().slice(0,16).replace('T',' ');
    return new Response('<h1>Test Gift: price and floor today</h1><h2 id="cheapest">Cheapest listings</h2>'+
      '<tr><td data-l="Number">#21</td><td data-l="Backdrop">Black</td><td data-l="Price, GRAM">12</td>'+
      '<td data-l="Marketplace">MRKT</td><td data-l=""><a href="https://t.me/bubbl/app?startapp=gift-11">Buy</a></td></tr>'+
      '</main><p>Last update: '+time+' UTC.</p>');
  }
  if(u.hostname==='fragment.com') return new Response('<div class="tm-no-found"></div>');
  if(u.hostname==='toncenter.com' && u.pathname==='/api/v3/actions') return Response.json({actions:[]});
  if(u.hostname==='t.me') return new Response('<div class="tgme_channel_history"></div>');
  if(u.hostname!=='api.telegram.org') throw Error('External call in test');
  const action=u.pathname.split('/').pop(), body=JSON.parse(opts.body);
  let result;
  switch(action){
    case 'setMyCommands': case 'setChatMenuButton':
      appendFileSync(join(dir,'menu.jsonl'),JSON.stringify(body)+'\n'); result=true;break;
    case 'getMe': result={id:1234,username:'demo_fake_bot'};break;
    case 'getWebhookInfo':result={url:''};break;
    case 'sendMessage':
      appendFileSync(join(dir,'tg-messages.jsonl'),JSON.stringify(body)+'\n');
      result={message_id:1}; break;
    case 'getUpdates': {
      await wait(100);
      const pairPath=join(dir,'pair-code');
      if(process.argv[2]==='telegram'&&!paired&&existsSync(pairPath)){
        paired=true;
        const code=readFileSync(pairPath,'utf8');
        result=[{update_id:3,message:{chat:{type:'private',id:9876},from:{id:9876},text:'/start '+code}}];
      } else if(process.argv[2]==='watch' && !commandsSent){
        commandsSent=true;
        const command = (update_id,id,text) => ({update_id,message:{chat:{type:'private',id},from:{id},text}});
        result=[command(4,1111,'/start'),command(5,9876,'/start'),command(6,9876,'/status@demo_fake_bot'),
          command(7,1111,'📊 Статистика'),command(8,9876,'📊 Статистика'),command(9,9876,'/stats@demo_fake_bot')];
      } else if(!checkAnswered && process.argv[2]==='watch' && existsSync(join(dir,'events.jsonl'))){
        const event=readFileSync(join(dir,'events.jsonl'),'utf8').trim().split('\n').map(JSON.parse).find(e=>e.type==='signal');
        if(event) {checkAnswered=true;result=[{update_id:10,message:{chat:{type:'private',id:9876},from:{id:9876},text:'/start check_'+event.code}}];}
      } else if(!leadChecked && process.argv[2]==='watch' && existsSync(join(dir,'events.jsonl'))){
        const lead=readFileSync(join(dir,'events.jsonl'),'utf8').trim().split('\n').map(JSON.parse).find(e=>e.type==='lead');
        if(lead) {
          leadChecked=true;
          const commands=['/start '+new URL(lead.bidUrl).searchParams.get('start'),'/start details_'+lead.code,'📊 Статистика'];
          result=commands.map((text,i)=>({update_id:11+i,message:{chat:{type:'private',id:9876},from:{id:9876},text}}));
        }
      }
      result??=[];break;
    }
    default:throw Error('Unexpected bot operation in test '+action);
  }
  return Response.json({ok:true,result});
};
