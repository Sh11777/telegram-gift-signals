param(
    [ValidateSet('menu','demo','setup','once','watch','check','report','telegram','swift','groups','portfolio','route-demo','tma','tma-demo')][string]$Mode = 'menu',
    [string]$Code
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$rootDir = $PSScriptRoot
$stateDir = Join-Path $rootDir 'data'
$env:GIFT_DATA_DIR = $stateDir
function Read-LocalSecret([string]$fileName) {
    $path = Join-Path $stateDir $fileName
    if (Test-Path -LiteralPath $path) {
        return (Get-Content -LiteralPath $path -Raw).Trim() | ConvertTo-SecureString
    }
}
function Save-LocalSecret([string]$fileName, [Security.SecureString]$secret) {
    [void][IO.Directory]::CreateDirectory($stateDir)
    $path = Join-Path $stateDir $fileName
    $tempPath = "$path.$PID.tmp"
    [IO.File]::WriteAllText($tempPath, (ConvertFrom-SecureString $secret))
    if ([IO.File]::Exists($path)) {
        $backupPath = "$path.$PID.bak"
        [IO.File]::Replace($tempPath, $path, $backupPath)
        [IO.File]::Delete($backupPath)
    }
    else { [IO.File]::Move($tempPath, $path) }
}
function Reveal-ForProcess([Security.SecureString]$secret) {
    if ($null -ne $secret) { return [Net.NetworkCredential]::new('', $secret).Password.Trim() }
}
function Get-NodeRuntime {
    $found = Get-Command node.exe -ErrorAction SilentlyContinue
    $binaries = @()
    if ($found) {
        $version = & $found.Source --version
        if ($version -match '^v(\d+)\.' -and [int]$matches[1] -ge 20) { return $found.Source }
    }
    if (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue) {
        try {
            $binaries += @(Get-AppxPackage '*CodexPrimaryRuntime*' -ErrorAction Stop |
                ForEach-Object { Join-Path $_.InstallLocation 'dependencies\node\bin\node.exe' })
        } catch { }
    }
    foreach ($bin in $binaries) {
        if ($bin -and (Test-Path -LiteralPath $bin)) {
            $version = & $bin --version
            if ($version -match '^v(\d+)\.' -and [int]$matches[1] -ge 20) { return $bin }
        }
    }
    throw 'Нужен Node.js версии 20 или выше. Установи LTS с https://nodejs.org/ и заново открой терминал.'
}
try {
    if ($Mode -eq 'menu') {
        Write-Host "1. Демо без ключей`n2. Сохранить ключ Portals`n3. Проверить живой рынок один раз`n4. Запустить наблюдение`n5. Подключить личный Telegram`n6. Отчёт"
        Write-Host "7. Подключить Swift (ключ партнёра)`n8. Подключить три торговых чата`n9. Баланс и сделки`n10. Симуляция Getgems → Portals"
        $modes = @{'1'='demo';'2'='setup';'3'='once';'4'='watch';'5'='telegram';'6'='report';'7'='swift';'8'='groups';'9'='portfolio';'10'='route-demo'}
        $choice = Read-Host 'Введи номер'
        if (!$modes.ContainsKey($choice)) { throw 'Выбери номер от 1 до 10.' }
        $Mode = $modes[$choice]
    }
    if ($Mode -eq 'setup') {
        $key = Read-Host 'Вставь ключ из Portals → Partner API (ввод скрыт)' -AsSecureString
        if ($key.Length -lt 1) { throw 'Введён пустой ключ.' }
        Save-LocalSecret 'portals.dpapi' $key
        Write-Host 'Ключ сохранён для текущего пользователя Windows. Следующая команда: .\start.cmd once'
        exit 0
    }
    if ($Mode -eq 'swift') {
        $key = Read-Host 'Вставь партнёрский ключ Swift Gifts (ввод скрыт)' -AsSecureString
        if ($key.Length -lt 1) { throw 'Введён пустой ключ.' }
        Save-LocalSecret 'swift.dpapi' $key
        Write-Host 'Ключ сохранён. Источник включится при следующем запуске сканера.'
        exit 0
    }
    $nodeBin = Get-NodeRuntime
    if ($Mode -eq 'groups' -or ($Mode -in @('once','watch') -and (Test-Path -LiteralPath (Join-Path $stateDir 'groups.dpapi')))) {
        $bundled = Join-Path (Split-Path (Split-Path (Split-Path $nodeBin))) 'python/python.exe'
        if (Test-Path -LiteralPath $bundled) { $env:GIFT_GROUP_PYTHON = $bundled }
        elseif (!$env:GIFT_GROUP_PYTHON) { $env:GIFT_GROUP_PYTHON = (Get-Command python.exe -ErrorAction Stop).Source }
        if ($Mode -eq 'groups') {
            $libraries = Join-Path $stateDir 'group-libs'
            if (!(Test-Path -LiteralPath (Join-Path $libraries 'Telethon-1.46.0.dist-info/METADATA'))) {
                & $env:GIFT_GROUP_PYTHON -m pip install --disable-pip-version-check --target $libraries 'Telethon==1.46.0'
                if ($LASTEXITCODE) { throw 'Не удалось подготовить Telethon для локального чтения групп.' }
            }
            & $env:GIFT_GROUP_PYTHON (Join-Path $rootDir 'group-reader.py') setup
            if ($LASTEXITCODE) { throw 'Привязка Telegram для чтения групп не завершена.' }
            Write-Host 'Сеанс сохранён. Чаты включатся при следующем запуске сканера.'
            exit 0
        }
        $env:GIFT_GROUP_SESSION = Reveal-ForProcess (Read-LocalSecret 'groups.dpapi')
    }
    if ($Mode -in @('once','watch') -and !$env:GIFT_SWIFT_KEY) {
        $env:GIFT_SWIFT_KEY = Reveal-ForProcess (Read-LocalSecret 'swift.dpapi')
    }
    if ($Mode -in @('once','watch','check','portfolio','tma') -and !$env:GIFT_PORTALS_KEY) {
        $env:GIFT_PORTALS_KEY = Reveal-ForProcess (Read-LocalSecret 'portals.dpapi')
    }
    if ($Mode -eq 'telegram') {
        $newToken = Read-Host 'Вставь токен нового личного бота от @BotFather (ввод скрыт)' -AsSecureString
        $env:GIFT_TELEGRAM_TOKEN = Reveal-ForProcess $newToken
    } elseif ($Mode -in @('watch','tma') -and !$env:GIFT_TELEGRAM_TOKEN) {
        $env:GIFT_TELEGRAM_TOKEN = Reveal-ForProcess (Read-LocalSecret 'telegram.dpapi')
    }
    if ($Mode -in @('once','watch','telegram')) {
        $mutexName = 'Local\GiftSignals-' + ([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($rootDir))).Replace('\','_').Replace('/','_')
        $mutex = New-Object Threading.Mutex($false,$mutexName)
        try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
        if (!$locked) { throw 'Сканер или привязка уже запущены. Сначала останови их через Ctrl+C.' }
        if ($Mode -eq 'watch') {
            [void][IO.Directory]::CreateDirectory($stateDir)
            $watchLock=[IO.File]::Open((Join-Path $stateDir 'watch.lock'),'OpenOrCreate','ReadWrite','None')
        }
    }
    $nodeArgs = @((Join-Path $rootDir 'scanner.mjs'), $Mode)
    if ($Mode -eq 'check') {
        if ($Code -notmatch '^[a-f0-9]{12}$') { throw 'Пример: .\start.cmd check 0123456789ab (подставь код из своего сигнала).' }
        $nodeArgs += $Code
    }
    & $nodeBin @nodeArgs
    $status = $LASTEXITCODE
    if ($status -eq 0 -and $Mode -eq 'telegram') { Save-LocalSecret 'telegram.dpapi' $newToken }
    exit $status
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($watchLock) { $watchLock.Dispose() }
    if ($locked) { $mutex.ReleaseMutex() }
    if ($mutex) { $mutex.Dispose() }
    Remove-Item Env:GIFT_PORTALS_KEY,Env:GIFT_TELEGRAM_TOKEN,Env:GIFT_GROUP_SESSION,Env:GIFT_SWIFT_KEY -ErrorAction SilentlyContinue
}
