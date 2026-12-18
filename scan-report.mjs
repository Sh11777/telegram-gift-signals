export async function collectScanReport(events) {
  const report={hits:0,leads:0,checks:0,same:0,changed:0,gone:0,delayed:0,routeStarts:0};
  const routeChecks = new Map();
  for await (const event of events) {
    if (event.type === 'signal') report.hits++;
    if (event.type === 'lead') report.leads++;
    if (event.type === 'getgems-route-start') report.routeStarts++;
    if (event.type === 'getgems-route-check') {
      const {checkpointSeconds:seconds,elapsedSeconds:elapsed} = event;
      if (!Number.isFinite(seconds) || !Number.isFinite(elapsed)) continue;
      const bucket = routeChecks.get(seconds) ?? {seconds,checked:0,original:0,any:0,room:0,min:Infinity,max:0};
      bucket.checked++;
      if (event.originalAmount != null) bucket.original++;
      if (event.bestAmount != null) bucket.any++;
      if (Number(event.transferAllowanceGram)>0) bucket.room++;
      bucket.min = Math.min(bucket.min,elapsed);
      bucket.max = Math.max(bucket.max,elapsed);
      routeChecks.set(seconds,bucket);
    }
    if (event.type === 'missed') report.delayed++;
    if (event.type !== 'paper') continue;
    report.checks++;
    if (event.status === 'same') report.same++;
    else if (event.status === 'changed') report.changed++;
    else report.gone++;
  }
  return {...report,routeChecks:[...routeChecks.values()].sort((a,b)=>a.seconds-b.seconds)};
}

export function scanReportLines(report) {
  return [
    'Сигналов: '+report.hits+'. Повторных наблюдений: '+report.checks+'.',
    'Предварительных внешних связок: '+report.leads+'.',
    'Те же цены: '+report.same+'. Цена изменилась, пороги ещё проходят: '+report.changed+
      '. Связка исчезла или перестала проходить пороги: '+report.gone+'.',
    'Пропущено окно наблюдения: '+report.delayed+'. Фактические секунды между чтениями записаны в журнале. Это наблюдения без сделок.',
    'Getgems → Portals · начато наблюдений '+report.routeStarts+'.',
    ...report.routeChecks.map(row=>'Через '+row.seconds+' с (фактически '+row.min+'–'+row.max+' с) · исходный оффер '+
      row.original+'/'+row.checked+' · подходящий оффер '+row.any+'/'+row.checked+' · остался запас на перенос '+row.room+'/'+row.checked+'.'),
  ];
}
