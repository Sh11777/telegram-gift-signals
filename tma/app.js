'use strict';

const byId=id=>document.getElementById(id);
const setText=(id,text)=>{byId(id).textContent=text;};
const demo=document.documentElement.dataset.mode==='demo';
const telegram=window.Telegram?.WebApp;
const initData=telegram?.initData;
const msTime=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const state={panel:'overview',kind:'all',count:30,view:null,loading:false};
const listNumber=new Intl.NumberFormat('ru-RU');
function amount(value) {
  if (typeof value!=='string' || !/^-?\d+(?:\.\d+)?$/.test(value)) return '—';
  const [whole,fraction]=value.replace(/^-/,'').split('.');
  return (value.startsWith('-')?'−':'')+listNumber.format(BigInt(whole))+(fraction?','+fraction:'');
}

function node(tag,text,className) {
  const element=document.createElement(tag);
  if (text!==null) element.textContent=text;
  if (className) element.className=className;
  return element;
}

function showPanel(panel) {
  state.panel=panel;
  for (const button of byId('sections').querySelectorAll('button')) {
    const active=button.dataset.panel===panel;
    button.setAttribute('aria-pressed',String(active));
    byId(button.dataset.panel).hidden=!active || !state.view;
  }
}

function drawBalances(portfolio) {
  byId('balances').replaceChildren(...portfolio.balances.map(balance=>{
    const card=node('article',null,'balance');
    card.append(node('h3',balance.label),node('strong',balance.value),node('small',balance.note));
    return card;
  }));
  const positions=portfolio.positions;
  setText('position-count',positions.count ?? '—');
  setText('capital',positions.capital===null?'Данные недоступны':amount(positions.capital)+' GRAM занято');
  setText('positions-note',positions.pending ? positions.pending+' операций на сверке' : 'Portals');
  setText('config-alert',portfolio.alert ?? '');
  byId('config-alert').hidden=!portfolio.alert;
}

function drawTrades(portfolio) {
  setText('trades-summary','Оплачено '+amount(portfolio.spent)+' GRAM · получено '+amount(portfolio.received)+' GRAM');
  const rows=portfolio.trades.filter(trade=>state.kind==='all' || trade.kind===state.kind);
  const list=byId('trade-list');
  list.replaceChildren(...rows.slice(0,state.count).map(trade=>{
    const sell=trade.kind==='sell';
    const row=node('li',null,'trade');
    const info=node('div',null);
    info.append(node('h3',trade.gift),node('small',(sell?'Продажа':'Покупка')+' · '+trade.venue+' · '+trade.time));
    if (sell && trade.fee!==null) info.append(node('small','Комиссия '+amount(trade.fee)+' GRAM'));
    const value=node('div',null,'trade-value');
    value.append(node('strong',amount(trade.amount)+' GRAM'));
    if (sell) value.append(node('small',amount(trade.profit)+' GRAM · итог',Number(trade.profit)<0?'negative':'positive'));
    row.append(info,value);
    return row;
  }));
  byId('trades-empty').hidden=rows.length>0;
  byId('more').hidden=rows.length<=state.count;
}

function drawObservations(observation, signals) {
  setText('route-summary','Начато наблюдений '+observation.routeStarts+' · из журнала сканера');
  byId('route-list').replaceChildren(...observation.routeChecks.map(check=>{
    const row=node('li',null,'route');
    const progress=node('progress',null);
    progress.max=check.checked;
    progress.value=check.room;
    progress.setAttribute('aria-label','Оставался запас на перевод');
    row.append(node('h3',check.seconds+' с · фактически '+check.min+'–'+check.max+' с'),
      progress,node('p','Запас на перевод '+check.room+'/'+check.checked+
        ' · исходный оффер '+check.original+'/'+check.checked+' · любой подходящий '+check.any+'/'+check.checked));
    return row;
  }));
  byId('route-empty').hidden=observation.routeChecks.length>0;
  byId('signals').replaceChildren(
    node('p','Сигналов '+observation.hits+' · внешних связок '+observation.leads+' · повторных наблюдений '+observation.checks),
    ...String(signals).split('\n').slice(1).filter(Boolean).map(line=>node('p',line))
  );
}

function render(view) {
  const {portfolio,observation,signals,at}=view;
  setText('day',portfolio.date+' · МСК');
  setText('result',amount(portfolio.result));
  byId('result').parentElement.classList.toggle('negative',Number(portfolio.result)<0);
  setText('result-rub',portfolio.resultRub===null?'Курс ₽ недоступен':'≈ '+portfolio.resultRub+' ₽ по справочному курсу');
  setText('buy-count',portfolio.buys);
  setText('sell-count',portfolio.sells);
  drawBalances(portfolio);
  drawTrades(portfolio);
  drawObservations(observation,signals);
  setText('load-status','Обновлено в '+msTime.format(at)+' МСК');
}

async function load() {
  if (state.loading) return;
  const error=byId('error');
  error.hidden=true;
  if (!demo && !initData) {
    setText('load-status','Требуется вход через Telegram');
    setText('error','Открой Mini App из личного чата с ботом командой /app.');
    error.hidden=false;
    return;
  }
  state.loading=true;
  byId('refresh').disabled=true;
  if (!state.view) setText('load-status','Загружаю данные…');
  try {
    const response=await fetch('/api/overview',{
      method:'POST',headers:demo?{}:{Authorization:'tma '+initData},cache:'no-store',
      signal:AbortSignal.timeout(20000),
    });
    const body=await response.json();
    if (!response.ok) throw Error(body.error);
    render(body);
    state.view=body;
    showPanel(state.panel);
  } catch (issue) {
    setText('load-status',state.view?'Последний снимок · обновление не удалось':'Обновление не удалось');
    setText('error',issue.message || 'Проверь соединение и попробуй снова.');
    error.hidden=false;
  } finally {
    state.loading=false;
    byId('refresh').disabled=false;
  }
}

byId('sections').addEventListener('click',event=>{
  const button=event.target.closest('button[data-panel]');
  if (button) showPanel(button.dataset.panel);
});
byId('trade-filters').addEventListener('click',event=>{
  const button=event.target.closest('button[data-kind]');
  if (!button || !state.view) return;
  state.kind=button.dataset.kind;
  state.count=30;
  for (const choice of byId('trade-filters').querySelectorAll('button'))
    choice.setAttribute('aria-pressed',String(choice===button));
  drawTrades(state.view.portfolio);
});
byId('more').addEventListener('click',()=>{
  state.count+=30;
  if (state.view) drawTrades(state.view.portfolio);
});
byId('refresh').addEventListener('click',load);
byId('demo-label').hidden=!demo;
telegram?.ready();
telegram?.expand();
void load();
setInterval(()=>{if (!document.hidden && state.view) void load();},30000);
