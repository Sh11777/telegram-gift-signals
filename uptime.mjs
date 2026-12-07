import {readFileSync,readdirSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';

const restartLimit=120000;
function append(spans,start,end) {
  if(end<=start)return;
  const last=spans.at(-1);
  if(last && start<=last[1])last[1]=Math.max(last[1],end);
  else spans.push([start,end]);
}

// Before uptime tracking, only successful scans had time stamps. Log names and times are Moscow local time.
export function recover(dir,now,enabled){
  const spans=[];
  let previous=0;
  for(const file of readdirSync(dir).sort()){
    const m=/^watch-(\d{4})(\d\d)(\d\d)-(\d{6})(?:-\d+)?\.log$/.exec(file);
    if(!m)continue;
    let midnight=Date.UTC(+m[1],+m[2]-1,+m[3],-3),last=0;
    let text;
    try{text=readFileSync(join(dir,file),'utf8');}catch{continue;}
    for(const line of text.split('\n')){
      if(line.includes('Управление · поиск остановлен')){previous=0;continue;}
      const t=/^(\d{1,2}):(\d\d):(\d\d) · .*: заявок \d+/.exec(line);
      if(!t)continue;
      const offset=(+t[1]*3600 + +t[2]*60 + +t[3])*1000;
      if(midnight+offset<last-43200000)midnight+=86400000;
      last=midnight+offset;
      if(last>now)continue;
      if(previous && last-previous<=restartLimit)append(spans,previous,last);
      previous=last;
    }
  }
  if(enabled && previous && now-previous<=restartLimit)append(spans,previous,now);
  return {spans,estimated:spans.length>0};
}

export function activeTime(dir,enabled,clock=Date.now){
  const file=join(dir,'active-time.json');
  let last=clock(),state;
  try{
    state=JSON.parse(readFileSync(file,'utf8'));
    if(!Array.isArray(state?.spans)||!state.spans.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)))throw Error();
  }catch{state=recover(dir,last,enabled);}
  const {spans}=state;
  if(enabled && Number.isFinite(state.restart) && last-state.restart<=restartLimit)
    append(spans,state.restart,last);
  delete state.restart;
  function save(){
    try{
      const temp=file+'.'+process.pid+'.tmp';
      writeFileSync(temp,JSON.stringify(state),{mode:0o600});
      renameSync(temp,file);
    }catch{console.error('Не удалось сохранить время работы.');}
  }
  function tick(){
    const now=clock();
    if(enabled && now-last<=30000)append(spans,last,now);
    last=now;
  }
  save();
  const timer=setInterval(()=>{if(enabled){tick();save();}},10000);
  timer.unref();
  return {
    set(next){tick();enabled=next;save();},
    duration(start,now){
      tick();
      const ms=spans.reduce((sum,[a,b])=>sum+Math.max(0,Math.min(now,b)-Math.max(start,a)),0);
      return {ms,estimated:state.estimated};
    },
    close(updating=false){
      clearInterval(timer);tick();
      if(updating && enabled)state.restart=last;
      save();
    },
  };
}
