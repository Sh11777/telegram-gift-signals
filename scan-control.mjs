import {readFileSync,writeFileSync,mkdirSync,renameSync} from 'node:fs';
import {join} from 'node:path';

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
