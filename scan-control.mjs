import {readFileSync,writeFileSync,mkdirSync,renameSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

// A request is only valid for one worker with a live Windows supervisor.
export function watchRestart(dir,stop){
  const worker=randomUUID();
  const read=name=>JSON.parse(readFileSync(join(dir,name),'utf8').replace(/^\uFEFF/,''));
  const state=join(dir,'restart-worker.json');
  try {writeFileSync(state,JSON.stringify({worker,pid:process.pid}),{mode:0o600});}
  catch {console.error('Фоновый перезапуск недоступен.');return ()=>{};}
  const timer=setInterval(()=>{
    if(!existsSync(join(dir,'restart-request.json')))return;
    try{
      const request=read('restart-request.json');
      if(request.worker!==worker || !(Math.abs(Date.now()-request.at)<30000))return;
      const listener=read('listener-status.json');
      if(!listener.workerRunning || !listener.instanceId || listener.instanceId!==request.listener ||
          !(Math.abs(Date.now()-Date.parse(listener.at))<25000))return;
      clearInterval(timer);
      stop();
    }catch{} // Incomplete or stale requests never stop a scanner.
  },1000);
  timer.unref();
  return ()=>clearInterval(timer);
}

export function scanControl(dir) {
  const file=join(dir,'scan-control.json');
  let enabled=false,revision=0;
  try { enabled=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))?.enabled===true; }
  catch(error) { if(error.code!=='ENOENT') console.error('Не удалось прочитать состояние поиска; поиск остановлен.'); }
  return {
    get enabled(){return enabled;},
    get revision(){return revision;},
    set(value){
      const next=value===true;
      mkdirSync(dir,{recursive:true});
      const tmp=file+'.'+process.pid+'.tmp';
      writeFileSync(tmp,JSON.stringify({enabled:next,changedAt:Date.now()}),{mode:0o600});
      renameSync(tmp,file);
      if(enabled!==next) revision++;
      enabled=next;
    },
  };
}
