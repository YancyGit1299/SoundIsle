<#
.SYNOPSIS
  音岛 SoundIsle 按用户安装（无需管理员权限）。

.DESCRIPTION
  从便携包目录把应用复制到当前用户目录：
    * 复制前逐文件校验 SHA256SUMS；
    * 默认安装到 %LOCALAPPDATA%\Programs\SoundIsle；
    * 在当前用户的“开始”菜单创建快捷方式；
    * 默认写入 HKCU 卸载项（设置 → 应用 → 安装的应用 中可见）；
    * 不写 HKLM、不请求管理员权限、不开机自启、不修改服务器或网络设置。
  加 -DryRun 只校验并打印计划，不写任何文件/快捷方式/注册表；
  加 -NoUninstallEntry / -NoStartMenu 可跳过对应步骤。
  安装不会自动启动程序，也不会创建或修改任何 .team 配置。

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\Install-SoundIsle.ps1

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\Install-SoundIsle.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [string]$SourceDir = '',
    [string]$InstallDir = '',
    [string]$StartMenuDir = '',
    [string]$UserDataDir = '',
    [switch]$NoStartMenu,
    [switch]$NoUninstallEntry,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

function Step([string]$Description, [scriptblock]$Action) {
    if ($DryRun) {
        Write-Host "  [DryRun] $Description"
        return
    }
    & $Action
}

function Get-FullPath([string]$Path) {
    return [System.IO.Path]::GetFullPath($Path)
}

function Test-PathInside([string]$Child, [string]$Parent) {
    $c = (Get-FullPath $Child).TrimEnd('\') + '\'
    $p = (Get-FullPath $Parent).TrimEnd('\') + '\'
    return $c.StartsWith($p, [System.StringComparison]::OrdinalIgnoreCase)
}

if (-not $SourceDir) { $SourceDir = $PSScriptRoot }
$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
if (-not $InstallDir) { $InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\SoundIsle' }
$InstallDir = Get-FullPath $InstallDir
if (-not $UserDataDir) { $UserDataDir = Join-Path $env:LOCALAPPDATA 'SoundIsle' }
$UserDataDir = Get-FullPath $UserDataDir
if (-not $StartMenuDir) { $StartMenuDir = [Environment]::GetFolderPath('Programs') }
$StartMenuDir = Get-FullPath $StartMenuDir

$required = @('SoundCore.exe', 'SoundIsle.exe', 'LoopbackCapture.exe', 'ffmpeg.exe', 'ffplay.exe', 'libopus.dll', 'Install-SoundIsle.ps1', 'Uninstall-SoundIsle.ps1', 'Update-SoundIsle.ps1', 'VERSION')
foreach ($name in $required) {
    if (-not (Test-Path -LiteralPath (Join-Path $SourceDir $name) -PathType Leaf)) {
        throw "便携包不完整，缺少 $name：$SourceDir"
    }
}
if (-not (Test-Path -LiteralPath (Join-Path $SourceDir 'SHA256SUMS') -PathType Leaf)) {
    throw "便携包不完整，缺少 SHA256SUMS：$SourceDir"
}
if ($SourceDir.TrimEnd('\') -ieq $InstallDir.TrimEnd('\')) {
    throw "当前目录就是安装目录，无需重复安装；升级请从新的便携包运行安装。"
}
if (Test-PathInside $InstallDir $SourceDir) {
    throw "安装目录不能位于便携包目录内部：$InstallDir"
}
if (Test-PathInside $SourceDir $InstallDir) {
    throw "请从便携包目录运行安装，不要从已安装目录内部运行。"
}

Write-Host "音岛 SoundIsle 按用户安装"
Write-Host "  来源：$SourceDir"
Write-Host "  安装：$InstallDir"

# 1) Verify every file listed in SHA256SUMS before touching the target.
$sumsPath = Join-Path $SourceDir 'SHA256SUMS'
$verified = @()
foreach ($line in (Get-Content -LiteralPath $sumsPath -Encoding UTF8)) {
    if ($line -match '^\s*$') { continue }
    if ($line -notmatch '^([0-9a-fA-F]{64})  (.+)$') { throw "SHA256SUMS 格式错误：$line" }
    $expected = $Matches[1].ToLowerInvariant()
    $name = $Matches[2]
    if ($name -match '[\\/]' -or $name -eq '.' -or $name -eq '..') { throw "SHA256SUMS 含非法文件名：$name" }
    $p = Join-Path $SourceDir $name
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { throw "缺少文件：$name" }
    $actual = (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw "SHA256 校验失败：$name" }
    $verified += $name
}
foreach ($name in ($required + 'Install-SoundIsle.ps1', 'Uninstall-SoundIsle.ps1')) {
    if ($verified -notcontains $name) { throw "SHA256SUMS 未覆盖必需文件：$name" }
}
Write-Host "  校验：$($verified.Count) 个文件 SHA-256 全部匹配"

# 2) Refuse to overwrite files of a running copy in the target directory.
$running = @(Get-Process -Name 'SoundIsle', 'SoundCore' -ErrorAction SilentlyContinue | Where-Object {
    try { $_.Path -and (Test-PathInside $_.Path $InstallDir) } catch { $false }
})
if ($running.Count -gt 0) {
    throw "安装目录中的音岛正在运行，请先退出 SoundIsle / SoundCore 再安装。"
}

$version = ((Get-Content -LiteralPath (Join-Path $SourceDir 'VERSION') -Encoding UTF8) | Select-Object -First 1).Trim()

# 3) Copy the verified package.
Step "复制 $($verified.Count) 个已校验文件到 $InstallDir" {
    if (-not (Test-Path -LiteralPath $InstallDir)) {
        New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    }
    foreach ($name in $verified) {
        Copy-Item -LiteralPath (Join-Path $SourceDir $name) -Destination (Join-Path $InstallDir $name) -Force
    }
    Copy-Item -LiteralPath $sumsPath -Destination (Join-Path $InstallDir 'SHA256SUMS') -Force
    Write-Host "  已复制 $($verified.Count) 个文件"
}

# 4) Start-menu shortcut for the current user (no desktop shortcut, no autostart).
$shortcut = Join-Path $StartMenuDir 'SoundIsle 音岛.lnk'
if (-not $NoStartMenu) {
    Step "创建开始菜单快捷方式 $shortcut" {
        New-Item -ItemType Directory -Path $StartMenuDir -Force | Out-Null
        $shell = New-Object -ComObject WScript.Shell
        try {
            $sc = $shell.CreateShortcut($shortcut)
            $sc.TargetPath = Join-Path $InstallDir 'SoundIsle.exe'
            $sc.WorkingDirectory = $InstallDir
            $sc.IconLocation = (Join-Path $InstallDir 'SoundIsle.exe') + ',0'
            $sc.Description = '音岛 SoundIsle'
            $sc.Save()
        } finally {
            [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell)
        }
        Write-Host "  快捷方式：$shortcut"
    }
} else {
    Write-Host "  快捷方式：已跳过（-NoStartMenu）"
}

# 5) Per-user Add/Remove Programs entry (HKCU only).
$regPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SoundIsle'
if (-not $NoUninstallEntry) {
    Step "写入当前用户卸载项（仅 HKCU）：$regPath" {
        $uninstall = Join-Path $InstallDir 'Uninstall-SoundIsle.ps1'
        $uninstallCmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $uninstall + '"'
        $sizeKb = 0
        try {
            $total = (Get-ChildItem -LiteralPath $InstallDir -File -Recurse | Measure-Object -Property Length -Sum).Sum
            if ($total) { $sizeKb = [int]($total / 1KB) }
        } catch { $sizeKb = 0 }
        if (-not (Test-Path -LiteralPath $regPath)) { New-Item -Path $regPath -Force | Out-Null }
        $props = @{
            DisplayName     = '音岛 SoundIsle'
            DisplayVersion  = $version
            Publisher       = 'SoundIsle'
            InstallLocation = $InstallDir
            DisplayIcon     = (Join-Path $InstallDir 'SoundIsle.exe')
            UninstallString = $uninstallCmd
            NoModify        = 1
            NoRepair        = 1
        }
        foreach ($key in $props.Keys) { Set-ItemProperty -LiteralPath $regPath -Name $key -Value $props[$key] }
        Set-ItemProperty -LiteralPath $regPath -Name 'EstimatedSize' -Value $sizeKb -Type DWord
        Write-Host "  卸载项：$regPath（仅当前用户 HKCU）"
    }
} else {
    Write-Host "  卸载项：已跳过（-NoUninstallEntry）"
}

# 6) Marker used by the uninstaller to confirm this directory is ours.
Step "写入安装标记 $InstallDir\.soundisle-install.json" {
    $info = [ordered]@{
        product              = 'SoundIsle'
        version              = $version
        installed_utc        = (Get-Date).ToUniversalTime().ToString('o')
        install_dir          = $InstallDir
        start_menu_shortcut  = $(if ($NoStartMenu) { $null } else { $shortcut })
        uninstall_entry      = (-not $NoUninstallEntry)
        uninstall_script     = (Join-Path $InstallDir 'Uninstall-SoundIsle.ps1')
        user_data_dir        = $UserDataDir
    }
    $info | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $InstallDir '.soundisle-install.json') -Encoding UTF8
}

Write-Host ""
if ($DryRun) {
    Write-Host "以上为 -DryRun 计划：只做了校验和读取，未写入任何文件、快捷方式或注册表。"
} else {
    Write-Host "安装完成：$InstallDir"
    Write-Host "请把服务器安装器生成的 SoundIsle.team 放到上述目录（本包不包含任何 .team）。"
    Write-Host "双击开始菜单中的“SoundIsle 音岛”或目录内 SoundIsle.exe 启动。"
    Write-Host "卸载：设置 → 应用 → 安装的应用 → 音岛 SoundIsle，或运行目录内 Uninstall-SoundIsle.ps1。"
}
