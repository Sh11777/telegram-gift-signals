import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readdirSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {units} from './market.mjs';
import {loadPortalsTrading} from './portals-trading.mjs';

const collection = {id:'00000000-0000-4000-8000-000000000001',name:'Учебный подарок'};
const giftId = '00000000-0000-4000-8000-000000000002';
const originalId = '00000000-0000-4000-8000-000000000003';
const backupId = '00000000-0000-4000-8000-000000000004';
const traits = {model:'Classic',backdrop:'Black',symbol:'Star'};
const catalog = {data:{collections:[collection]},fee:units('0.02')};
const config = {enabled:true,maxBuyRub:'5000',budgetRub:'5000',minProfitRub:'10',reserveGram:'10'};
const allowed = ()=>true;
const acceptPath = id=>'collection-offers/'+id+'/accept';

async function scenario(dir,{originalDisappears,backupAmount,lateAmount,expectedProfit},print) {
  const events=[];
  let received=false, sold=false, attempts=0, notices=0;
  const api = async path=>{
    assert.equal(path,'offers/nft/'+giftId);
    assert.ok(received && !sold);
    return {nft:{id:giftId,collection_id:collection.id,status:'unlisted'},offers:[]};
  };
  api.post = async(path,body,canWrite)=>{
    assert.ok(received && !sold,'продавать можно после подтверждения зачисления');
    if (path === 'collection-offers/best') return {items:[{...body.items[0],offer:backupAmount ? {
      id:backupId,status:'pending',collection_id:collection.id,amount:backupAmount,available_nfts:1,
    } : null}]};
    assert.equal(canWrite(),true);
    attempts++;
    if (path === acceptPath(originalId)) {
      assert.deepEqual(body,{amount:'9',nft_ids:[giftId]});
      if (originalDisappears) throw Object.assign(Error('Учебный оффер исчез во время перевода.'),{status:404});
    } else {
      assert.equal(path,acceptPath(backupId));
      assert.deepEqual(body,{amount:backupAmount,nft_ids:[giftId]});
    }
    sold=true;
    return null;
  };
  const reload = ()=>loadPortalsTrading(dir,api,(_type,event)=>events.push(event),{
    config,notifyWaiting:async()=>{notices++;},
  });
  const startedAt=Date.now();
  const purchase = {giftId,collectionId:collection.id,name:collection.name,traits,number:42,
    ask:'8',cost:'8.2',phase:'owned',startedAt,offer:{id:originalId,amount:'9',kind:'collection'}};
  print('Getgems · покупка 8 GRAM · расходы на перевод 0,2 GRAM.');
  await reload().resume(catalog,allowed);
  assert.equal(attempts,0);
  print('Перевод в пути · до зачисления попыток продажи '+attempts+'.');
  received=true;
  writeFileSync(join(dir,'portals-positions.json'),JSON.stringify([purchase]));
  await reload().resume(catalog,allowed);
  if (lateAmount) {
    assert.equal(reload().openCount,1);
    assert.equal(notices,1);
    await reload().resume(catalog,allowed);
    assert.equal(notices,1);
    print('На Portals нет покупателя · позиция сохранена, владелец получил одно учебное уведомление.');
    backupAmount=lateAmount;
    await reload().resume(catalog,allowed);
  }
  const sale = events.find(x=>x.status==='sold');
  assert.ok(sold);
  assert.equal(reload().openCount,0);
  assert.equal(sale.profit,expectedProfit);
  print('Portals · продажа за '+sale.soldFor+' GRAM · чистый результат '+sale.profit+' GRAM.');
  return {soldFor:sale.soldFor,profit:sale.profit,notices};
}

export async function runRouteSimulation(print=console.log) {
  const dir = mkdtempSync(join(tmpdir(),'gift-route-demo-'));
  const cases = [
    {label:'Исходный оффер сохранился',expectedProfit:'0.62'},
    {label:'Исходный оффер исчез, есть запасной',originalDisappears:true,backupAmount:'7.5',expectedProfit:'-0.85'},
    {label:'Покупатель появился позже',originalDisappears:true,lateAmount:'8.7',expectedProfit:'0.326'},
  ];
  const summaries=[];
  print('Симуляция Getgems → Portals · учебные цены и зачисление, без сети.');
  try {
    for (const [index,example] of cases.entries()) {
      const state=join(dir,String(index));
      mkdirSync(state);
      print('\n'+example.label);
      try { summaries.push(await scenario(state,example,print)); }
      finally {
        for (const file of readdirSync(state)) unlinkSync(join(state,file));
        rmdirSync(state);
      }
    }
  } finally { rmdirSync(dir); }
  return summaries;
}
