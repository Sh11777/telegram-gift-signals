$ErrorActionPreference='Stop'
$dataDir=Join-Path $PSScriptRoot 'data'
$stateFile=Join-Path $dataDir 'watch-process.json'
$lockFile=Join-Path $dataDir 'watch.lock'
$launcher=Join-Path $PSScriptRoot 'run.ps1'
function Test-WatcherLock {
    try {
        $stream=[IO.File]::Open($lockFile,'OpenOrCreate','ReadWrite','None')
        $stream.Dispose()
        return $false
    } catch [IO.IOException] { return $true }
}
$mutexKey=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($PSScriptRoot)).Replace('/','_')
$mutex=[Threading.Mutex]::new($false,"Local\GiftSignalsRestart-$mutexKey")
try {
    try { $owned=$mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned=$true }
    if (!$owned) { throw 'Перезапуск уже выполняется.' }
    [void][IO.Directory]::CreateDirectory($dataDir)
    if (Test-Path -LiteralPath $stateFile) {
        $old=Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
        $running=Get-Process -Id ([int]$old.processId) -ErrorAction SilentlyContinue
        if ($running -and $running.StartTime.ToUniversalTime().Ticks -eq [long]$old.startUtcTicks) {
            $info=Get-CimInstance Win32_Process -Filter "ProcessId=$($running.Id)"
            $workerPattern='(?i)(?:^|[\s\\/"])scanner\.mjs"?\s+"?watch"?(?:\s|$)'
            if ($running.ProcessName -eq 'node' -and $info.CommandLine -match $workerPattern) {
                Stop-Process -InputObject $running -ErrorAction Stop
            } elseif ($running.ProcessName -in @('powershell','pwsh')) {
                $children=@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($running.Id) AND Name='node.exe'" |
                    Where-Object { $_.CommandLine -match $workerPattern })
                if ($children.Count -ne 1) { throw 'Не удалось однозначно определить дочерний сканер. Второй экземпляр не запущен.' }
                $child=Get-Process -Id $children[0].ProcessId
                Stop-Process -InputObject $child -ErrorAction Stop
            } else { throw 'Процесс из журнала не опознан как сканер. Второй экземпляр не запущен.' }
            [void]$running.WaitForExit(5000)
            for ($i=0; $i -lt 12 -and (Test-WatcherLock); $i++) { Start-Sleep -Milliseconds 250 }
        }
    }
    if (Test-WatcherLock) { throw 'Рабочий сканер держит блокировку в другом сеансе. Запусти restart.cmd в своей Windows.' }
    $stamp=Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $stdout=Join-Path $dataDir "watch-$stamp.log"
    $stderr=Join-Path $dataDir "watch-$stamp.err.log"
    $p=Start-Process powershell.exe -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',('"{0}"' -f $launcher),'watch') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    $ticks=[string]$p.StartTime.ToUniversalTime().Ticks
    $deadline=(Get-Date).AddSeconds(30)
    do {
        Start-Sleep -Milliseconds 400
        $p.Refresh()
        if ($p.HasExited) { throw "Сканер завершился при запуске. Журнал: $stderr" }
        $ready=(Test-WatcherLock) -and (Select-String -LiteralPath $stdout -SimpleMatch 'Portals ·' -Quiet)
    } until ($ready -or (Get-Date) -ge $deadline)
    $state=@{processId=$p.Id;startUtcTicks=$ticks;stdout=[IO.Path]::GetFileName($stdout);stderr=[IO.Path]::GetFileName($stderr)}
    $tmp="$stateFile.$PID.tmp"
    [IO.File]::WriteAllText($tmp,($state | ConvertTo-Json -Compress))
    if ([IO.File]::Exists($stateFile)) {
        $backup="$stateFile.$PID.bak"
        [IO.File]::Replace($tmp,$stateFile,$backup)
        [IO.File]::Delete($backup)
    } else { [IO.File]::Move($tmp,$stateFile) }
    if (!$ready) { throw "Процесс запущен, проверка Telegram ещё не завершена. Журнал: $stderr" }
    Write-Output "Сканер запущен в фоне. PID $($p.Id)."
} finally {
    if ($owned) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
