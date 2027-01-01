<#
.SYNOPSIS
  音岛 SoundIsle 原生端安全更新器（由 SoundIsle.exe 在退出前启动）。

.DESCRIPTION
  * 只接受清单中列出的文件（由已校验的 native-update.json 提供）；
  * 校验补丁/完整 ZIP 的每个文件 SHA-256 和目标版本；
  * 等 SoundIsle/SoundCore 退出后备份被替换文件，再逐个覆盖；
  * 更新后重新校验全部目标文件；任何一步失败都回滚并重启旧版；
  * 不删除 SoundIsle.team、用户数据目录或安装目录里的未知文件。

  正常由客户端调用，不需要手动运行。测试可加 -NoRestart -NoDialogs。
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$InstallDir,
    [Parameter(Mandatory=$true)][string]$PackageZip,
    [Parameter(Mandatory=$true)][string]$FilesJson,
    [Parameter(Mandatory=$true)][string]$TargetVersion,
    [Parameter(Mandatory=$true)][string]$OldVersion,
    [Parameter(Mandatory=$true)][ValidateSet('patch','full')][string]$Mode,
    [int]$ParentPid = 0,
    [int]$CorePid = 0,
    [string]$LogPath = '',
    [switch]$NoRestart,
    [switch]$NoDialogs
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression

$script:updatesRoot = Join-Path $env:LOCALAPPDATA 'SoundIsle\updates'
if (-not $LogPath) { $LogPath = Join-Path $script:updatesRoot 'last-update.log' }
$script:logPath = [System.IO.Path]::GetFullPath($LogPath)
$script:logDir = Split-Path -Parent $script:logPath
if ($script:logDir) { New-Item -ItemType Directory -Path $script:logDir -Force | Out-Null }

function Write-UpdateLog([string]$Message) {
    try {
        Add-Content -LiteralPath $script:logPath -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $Message) -Encoding UTF8
    } catch { }
}

function Show-UpdateFailure([string]$Message) {
    Write-UpdateLog ('FAILURE: ' + $Message)
    if ($NoDialogs) { return }
    try {
        Add-Type -AssemblyName System.Windows.Forms -ErrorAction SilentlyContinue
        [System.Windows.Forms.MessageBox]::Show(
            "音岛自动更新失败，已恢复旧版本并重新启动。`r`n`r`n" + $Message +
            "`r`n`r`n详细日志：" + $script:logPath,
            '音岛更新失败',
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Error
        ) | Out-Null
    } catch { }
}

function Test-ProcessAlive([int]$ProcessId) {
    if ($ProcessId -le 0) { return $false }
    try {
        $p = Get-Process -Id $ProcessId -ErrorAction Stop
        return (-not $p.HasExited)
    } catch { return $false }
}

function Get-InstallProcesses([string]$Root) {
    $prefix = $Root.TrimEnd('\') + '\'
    try {
        @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
            if ($_.ProcessName -notmatch '^(SoundIsle|SoundCore|ffmpeg|ffplay|LoopbackCapture)$') { return $false }
            try { return ($_.Path -and $_.Path.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) }
            catch { return $false }
        })
    } catch { @() }
}

function Wait-ForInstallExit([string]$Root, [int]$ParentId, [int]$CoreId) {
    $deadline = (Get-Date).AddSeconds(25)
    while ((Get-Date) -lt $deadline -and ((Test-ProcessAlive $ParentId) -or (Test-ProcessAlive $CoreId))) {
        Start-Sleep -Milliseconds 200
    }
    foreach ($id in @($ParentId, $CoreId)) {
        if ($id -gt 0 -and (Test-ProcessAlive $id)) {
            try { Stop-Process -Id $id -Force -ErrorAction Stop; Write-UpdateLog ("force-stopped pid " + $id) } catch { }
        }
    }
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline) {
        $left = @(Get-InstallProcesses $Root)
        if ($left.Count -eq 0) { return }
        Start-Sleep -Milliseconds 300
    }
    $left = @(Get-InstallProcesses $Root)
    foreach ($p in $left) {
        try { Stop-Process -Id $p.Id -Force -ErrorAction Stop; Write-UpdateLog ("force-stopped leftover " + $p.ProcessName + " pid=" + $p.Id) } catch { }
    }
    Start-Sleep -Milliseconds 500
    if ((@(Get-InstallProcesses $Root)).Count -gt 0) { throw '安装目录中的音岛进程未能退出，文件被占用' }
}

function Get-Sha256([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Restore-BackupFiles([string]$Install, [string]$BackupDir, [string[]]$Changed, [hashtable]$Existed) {
    $failures = New-Object System.Collections.Generic.List[string]
    foreach ($name in $Changed) {
        $target = Join-Path $Install $name
        if ($Existed.ContainsKey($name) -and $Existed[$name] -eq $true) {
            $source = Join-Path $BackupDir $name
            if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
                Write-UpdateLog ('ROLLBACK MISSING BACKUP: ' + $name)
                $failures.Add($name)
                continue
            }
            $same = $false
            if (Test-Path -LiteralPath $target -PathType Leaf) {
                try { $same = ((Get-Sha256 $target) -eq (Get-Sha256 $source)) } catch { $same = $false }
            }
            if ($same) { continue }
            try {
                Copy-Item -LiteralPath $source -Destination $target -Force
            } catch {
                Write-UpdateLog ('ROLLBACK COPY FAILED: ' + $name + ' :: ' + $_.Exception.Message)
                $failures.Add($name)
            }
        } else {
            if (Test-Path -LiteralPath $target -PathType Leaf) {
                try { Remove-Item -LiteralPath $target -Force } catch {
                    Write-UpdateLog ('ROLLBACK REMOVE FAILED: ' + $name + ' :: ' + $_.Exception.Message)
                    $failures.Add($name)
                }
            }
        }
    }
    if ($failures.Count -gt 0) { throw ('回滚未能恢复：' + ($failures -join ', ')) }
    Write-UpdateLog 'rollback files restored'
}

function Start-Island([string]$Install) {
    if ($NoRestart) { return $true }
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = Join-Path $Install 'SoundIsle.exe'
        $psi.WorkingDirectory = $Install
        $psi.UseShellExecute = $true
        $proc = [System.Diagnostics.Process]::Start($psi)
        Start-Sleep -Milliseconds 1200
        if ($null -eq $proc -or $proc.HasExited) { return $false }
        return $true
    } catch {
        Write-UpdateLog ('start SoundIsle failed: ' + $_.Exception.Message)
        return $false
    }
}

$install = ''
$work = ''
$stage = ''
$backupDir = ''
$zipEntries = New-Object System.Collections.Generic.List[string]
$existed = @{}
$backupMade = $false
$expected = @{}

try {
    Write-UpdateLog ('BEGIN old=' + $OldVersion + ' target=' + $TargetVersion + ' mode=' + $Mode + ' pid=' + $PID)
    $install = (Resolve-Path -LiteralPath $InstallDir).Path.TrimEnd('\')
    $zipPath = (Resolve-Path -LiteralPath $PackageZip).Path
    $metaPath = (Resolve-Path -LiteralPath $FilesJson).Path
    if (-not (Test-Path -LiteralPath (Join-Path $install 'SoundIsle.exe') -PathType Leaf)) { throw '安装目录缺少 SoundIsle.exe' }
    if (-not (Test-Path -LiteralPath $zipPath -PathType Leaf)) { throw '更新包不存在' }
    if (-not (Test-Path -LiteralPath $metaPath -PathType Leaf)) { throw '更新元数据不存在' }
    if ($Mode -notin @('patch','full')) { throw '更新模式无效' }

    $meta = Get-Content -LiteralPath $metaPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ([string]$meta.version -ne $TargetVersion) { throw '更新元数据版本与目标版本不一致' }
    if ([string]$meta.mode -ne $Mode) { throw '更新元数据模式不一致' }
    if ([string]$meta.oldVersion -ne $OldVersion) { throw '更新元数据旧版本不一致' }
    if ($null -eq $meta.files) { throw '更新元数据缺少 files' }

    foreach ($prop in $meta.files.PSObject.Properties) {
        $name = [string]$prop.Name
        $sha = ([string]$prop.Value.sha256).ToLowerInvariant()
        $bytes = [int64]$prop.Value.bytes
        if (-not $name -or $name -ne $name.Trim() -or $name -in @('.','..')) { throw ('非法目标文件名：' + $name) }
        if ($name -match '[\\/:*?"<>|]') { throw ('非法目标文件名：' + $name) }
        if ($name -match '\.team$') { throw ('更新清单不得包含 .team 文件：' + $name) }
        if ($sha -notmatch '^[0-9a-f]{64}$') { throw ('目标文件 SHA-256 无效：' + $name) }
        if ($bytes -le 0) { throw ('目标文件大小无效：' + $name) }
        if ($expected.ContainsKey($name)) { throw ('更新清单目标文件重复：' + $name) }
        $expected[$name] = [pscustomobject]@{ Sha = $sha; Bytes = $bytes }
    }
    foreach ($req in @('SoundIsle.exe','SoundCore.exe','LoopbackCapture.exe','ffmpeg.exe','libopus.dll','VERSION','SHA256SUMS','Update-SoundIsle.ps1')) {
        if (-not $expected.ContainsKey($req)) { throw ('更新清单缺少关键文件：' + $req) }
    }

    # Wait for the UI/core to release file handles before touching the install dir.
    Wait-ForInstallExit $install $ParentPid $CorePid

    # Work dir is also the retained rollback backup location.
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $safeOld = $OldVersion -replace '[^0-9A-Za-z._-]', '_'
    $safeTarget = $TargetVersion -replace '[^0-9A-Za-z._-]', '_'
    New-Item -ItemType Directory -Path $script:updatesRoot -Force | Out-Null
    $work = Join-Path $script:updatesRoot ('rollback-' + $safeOld + '-to-' + $safeTarget + '-' + $stamp + '-' + $PID)
    $stage = Join-Path $work 'stage'
    $backupDir = Join-Path $work 'backup'
    New-Item -ItemType Directory -Path $stage -Force | Out-Null
    New-Item -ItemType Directory -Path $backupDir -Force | Out-Null

    # Inspect/validate the ZIP before extraction (only SoundIsle/<safe-file>).
    $zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
    try {
        foreach ($entry in $zip.Entries) {
            $full = $entry.FullName
            if ($full.EndsWith('/')) {
                if ($full -ne 'SoundIsle/') { throw ('压缩包含未允许目录：' + $full) }
                continue
            }
            if ($full -notmatch '^SoundIsle/[^/]+$') { throw ('压缩包结构非法：' + $full) }
            $rel = $full.Substring(10)
            if (-not $expected.ContainsKey($rel)) { throw ('压缩包含未允许文件：' + $rel) }
            if ($zipEntries.Contains($rel)) { throw ('压缩包文件重复：' + $rel) }
            $zipEntries.Add($rel)
        }
    } finally { $zip.Dispose() }
    if ($zipEntries.Count -eq 0) { throw '压缩包为空' }

    # Determine which current files actually need replacing. A patch must carry
    # every changed file; a full package must carry the complete target set.
    $needUpdate = New-Object System.Collections.Generic.List[string]
    foreach ($name in @($expected.Keys)) {
        $path = Join-Path $install $name
        $same = $false
        if (Test-Path -LiteralPath $path -PathType Leaf) {
            $actualSha = Get-Sha256 $path
            $actualLen = (Get-Item -LiteralPath $path).Length
            $same = ($actualSha -eq $expected[$name].Sha -and $actualLen -eq $expected[$name].Bytes)
        }
        if (-not $same) { $needUpdate.Add($name) }
    }
    if ($Mode -eq 'full') {
        foreach ($name in @($expected.Keys)) {
            if (-not $zipEntries.Contains($name)) { throw ('完整包缺少目标文件：' + $name) }
        }
    } else {
        if ($needUpdate.Count -eq 0) { throw '当前文件已经是目标版本，无需补丁更新' }
        foreach ($name in $needUpdate) {
            if (-not $zipEntries.Contains($name)) { throw ('增量包缺少需要更新的文件：' + $name) }
        }
    }
    Write-UpdateLog ('planned entries=' + $zipEntries.Count + ' needUpdate=' + $needUpdate.Count + ' mode=' + $Mode)

    [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $stage)
    $src = Join-Path $stage 'SoundIsle'
    if (-not (Test-Path -LiteralPath $src -PathType Container)) { throw '解压后缺少 SoundIsle 目录' }

    # Verify every extracted payload file against the signed-by-TLS manifest.
    foreach ($name in $zipEntries) {
        $payload = Join-Path $src $name
        if (-not (Test-Path -LiteralPath $payload -PathType Leaf)) { throw ('包内缺少文件：' + $name) }
        $gotSha = Get-Sha256 $payload
        if ($gotSha -ne $expected[$name].Sha) { throw ('包内文件 SHA-256 不符：' + $name) }
        if ((Get-Item -LiteralPath $payload).Length -ne $expected[$name].Bytes) { throw ('包内文件大小不符：' + $name) }
    }
    if ($Mode -eq 'full') {
        foreach ($name in @($expected.Keys)) {
            if (-not (Test-Path -LiteralPath (Join-Path $src $name) -PathType Leaf)) { throw ('完整包缺少文件：' + $name) }
        }
    }

    # Backup only files we are going to overwrite.
    foreach ($name in $zipEntries) {
        $target = Join-Path $install $name
        $had = Test-Path -LiteralPath $target -PathType Leaf
        $existed[$name] = $had
        if ($had) { Copy-Item -LiteralPath $target -Destination (Join-Path $backupDir $name) -Force }
    }
    $backupMade = $true
    Write-UpdateLog ('backup ready: ' + $backupDir)

    foreach ($name in $zipEntries) {
        Copy-Item -LiteralPath (Join-Path $src $name) -Destination (Join-Path $install $name) -Force
    }
    Write-UpdateLog ('copied ' + $zipEntries.Count + ' files')

    # Full target verification: catches a missing/partial patch as well as copy errors.
    foreach ($name in @($expected.Keys)) {
        $target = Join-Path $install $name
        if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { throw ('更新后缺少文件：' + $name) }
        $gotSha = Get-Sha256 $target
        if ($gotSha -ne $expected[$name].Sha) { throw ('更新后文件 SHA-256 不符：' + $name) }
        if ((Get-Item -LiteralPath $target).Length -ne $expected[$name].Bytes) { throw ('更新后文件大小不符：' + $name) }
    }
    $installedVersion = (Get-Content -LiteralPath (Join-Path $install 'VERSION') -Raw -Encoding UTF8).Trim()
    if ($installedVersion -ne $TargetVersion) { throw '更新后 VERSION 与目标版本不一致' }
    Write-UpdateLog ('verified all ' + $expected.Count + ' target files; version=' + $installedVersion)

    if (-not $NoRestart) {
        $started = Start-Island $install
        if (-not $started) { throw '新版启动失败' }
        Write-UpdateLog 'new version launched'
    }

    $result = [ordered]@{
        result = 'success'
        from = $OldVersion
        to = $TargetVersion
        mode = $Mode
        completedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
        backupDir = $work
        log = $script:logPath
    }
    $result | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $script:updatesRoot 'last-update.json') -Encoding UTF8
    # Staging is no longer needed; the changed-file backup is retained for manual rollback.
    try { if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force } } catch { }
    try { if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force } } catch { }
    try { if (Test-Path -LiteralPath $metaPath) { Remove-Item -LiteralPath $metaPath -Force } } catch { }
    Write-UpdateLog ('SUCCESS ' + $OldVersion + ' -> ' + $TargetVersion)
    exit 0
} catch {
    $err = $_.Exception.Message
    Write-UpdateLog ('ERROR: ' + $err)
    if ($backupMade) {
        try {
            Restore-BackupFiles $install $backupDir $zipEntries.ToArray() $existed
        } catch {
            Write-UpdateLog ('ROLLBACK FAILED: ' + $_.Exception.Message)
            $err = $err + '；回滚失败：' + $_.Exception.Message
        }
    }
    if ($install) {
        $restarted = Start-Island $install
        Write-UpdateLog ('old version restart=' + $restarted)
    }
    if (-not $NoDialogs -and $install) { Show-UpdateFailure $err }
    exit 1
}
