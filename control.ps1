param([ValidateSet('Start','Restart','Stop')][string]$Action='Start',[string]$ResultFile)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$dataDir=Join-Path $PSScriptRoot 'data'
$stateFile=Join-Path $dataDir 'watch-process.json'
$lockFile=Join-Path $dataDir 'watch.lock'
function Complete-Action([bool]$ok,[string]$message) {
    if ($ResultFile) {
        [IO.File]::WriteAllText($ResultFile,(@{ok=$ok;message=$message} | ConvertTo-Json -Compress),[Text.Encoding]::UTF8)
    }
    if ($ok) { Write-Output $message } else { [Console]::Error.WriteLine($message) }
}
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
    if (!$owned) { throw 'Другое окно уже управляет ботом. Подожди несколько секунд.' }
    [void][IO.Directory]::CreateDirectory($dataDir)
    $running=$null
    if (Test-Path -LiteralPath $stateFile) {
        $old=Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
        $running=Get-Process -Id ([int]$old.processId) -ErrorAction SilentlyContinue
        if ($running -and $running.StartTime.ToUniversalTime().Ticks -ne [long]$old.startUtcTicks) { $running=$null }
    }
    if ($Action -eq 'Start' -and ($running -or (Test-WatcherLock))) {
        Complete-Action $true 'Бот уже запущен. Вторая копия не требуется.'
        exit 0
    }
    if ($Action -eq 'Restart' -and !$running -and (Test-WatcherLock) -and (Test-Path (Join-Path $dataDir 'restart-worker.json'))) {
        $worker=Get-Content -Raw (Join-Path $dataDir 'restart-worker.json') | ConvertFrom-Json
        $listener=Get-Content -Raw (Join-Path $dataDir 'listener-status.json') | ConvertFrom-Json
        if (!$listener.workerRunning -or !$listener.instanceId -or !$worker.worker -or
            [Math]::Abs(([DateTimeOffset]::UtcNow-[DateTimeOffset]::Parse([string]$listener.at)).TotalSeconds) -gt 25) {
            throw 'Нет свежего подтверждения работы фонового обработчика.'
        }
        $request=@{worker=$worker.worker;listener=$listener.instanceId;at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
        [IO.File]::WriteAllText((Join-Path $dataDir 'restart-request.json'),($request | ConvertTo-Json -Compress))
        Complete-Action $true 'Запрос на перезапуск передан. Проверь смену процесса и журнал.'
        exit 0
    }
    if ($Action -in @('Stop','Restart') -and $running) {
        $info=Get-CimInstance Win32_Process -Filter "ProcessId=$($running.Id)"
        $workerPattern='(?i)(?:^|[\s"])'+[regex]::Escape((Join-Path $PSScriptRoot 'scanner.mjs'))+'"?\s+"?watch"?(?:\s|$)'
        if ($running.ProcessName -eq 'node' -and $info.CommandLine -match $workerPattern) {
            Stop-Process -InputObject $running -ErrorAction Stop
        } elseif ($running.ProcessName -in @('powershell','pwsh')) {
            $launcherPattern=[regex]::Escape((Join-Path $PSScriptRoot 'run.ps1'))
            if ($info.CommandLine -notmatch $launcherPattern) { throw 'Записанный процесс не является этим ботом. Он не остановлен.' }
            $children=@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($running.Id) AND Name='node.exe'" |
                Where-Object { $_.CommandLine -match $workerPattern })
            if ($children.Count -ne 1) { throw 'Не удалось однозначно определить процесс бота. Ничего не остановлено.' }
            Stop-Process -Id $children[0].ProcessId -ErrorAction Stop
        } else { throw 'Записанный процесс не опознан как бот. Он не остановлен.' }
        [void]$running.WaitForExit(5000)
        for ($i=0; $i -lt 12 -and (Test-WatcherLock); $i++) { Start-Sleep -Milliseconds 250 }
    }
    if (Test-WatcherLock) { throw 'Бот работает из другого окна. Останови его в том окне; вторая копия не запущена.' }
    if ($Action -eq 'Stop') { Complete-Action $true 'Бот остановлен.'; exit 0 }
    foreach ($required in @('portals.dpapi','telegram.dpapi','telegram.json')) {
        if (!(Test-Path -LiteralPath (Join-Path $dataDir $required))) { throw "Не найдены сохранённые настройки $required. Сначала подключи ключи через start.cmd setup / telegram." }
    }
    $stamp=Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $stdout=Join-Path $dataDir "watch-$stamp.log"
    $stderr=Join-Path $dataDir "watch-$stamp.err.log"
    $launcher=Join-Path $PSScriptRoot 'run.ps1'
    $nativePowerShell=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $p=Start-Process $nativePowerShell -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',('"{0}"' -f $launcher),'watch') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    $state=@{processId=$p.Id;startUtcTicks=[string]$p.StartTime.ToUniversalTime().Ticks;stdout=[IO.Path]::GetFileName($stdout);stderr=[IO.Path]::GetFileName($stderr)}
    $tmp="$stateFile.$PID.tmp"
    [IO.File]::WriteAllText($tmp,($state | ConvertTo-Json -Compress))
    if ([IO.File]::Exists($stateFile)) {
        $backup="$stateFile.$PID.bak"
        [IO.File]::Replace($tmp,$stateFile,$backup)
        [IO.File]::Delete($backup)
    } else { [IO.File]::Move($tmp,$stateFile) }
    $deadline=(Get-Date).AddSeconds(30)
    do {
        Start-Sleep -Milliseconds 400
        $p.Refresh()
        if ($p.HasExited) {
            $reason=(Get-Content -LiteralPath $stderr -Tail 4 -ErrorAction SilentlyContinue) -join "`n"
            throw "Бот не запустился. $reason"
        }
        $ready=(Test-WatcherLock) -and (Select-String -LiteralPath $stdout -SimpleMatch 'Portals ·' -Quiet)
    } until ($ready -or (Get-Date) -ge $deadline)
    if ($ready) { Complete-Action $true 'Бот запущен. Telegram подключён; идёт проверка рынков.' }
    else { Complete-Action $true 'Процесс запущен. Подключение ещё выполняется — статус обновится автоматически.' }
} catch {
    Complete-Action $false $_.Exception.Message
    exit 1
} finally {
    if ($owned) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
