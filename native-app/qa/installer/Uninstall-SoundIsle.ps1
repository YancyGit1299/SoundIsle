<#
.SYNOPSIS
  音岛 SoundIsle 按用户卸载（无需管理员权限）。

.DESCRIPTION
  由安装目录内的 Uninstall-SoundIsle.ps1 或“设置 → 应用”调用：
    * 若安装目录中仍有 SoundIsle / SoundCore 进程在运行，默认拒绝卸载，请先退出程序；
    * 默认保留用户数据目录（%LOCALAPPDATA%\SoundIsle）以及安装目录里的 *.team 配置
      （*.team 会先移动到用户数据目录下的 team-backup-<时间> 子目录）；
    * 删除开始菜单快捷方式、当前用户卸载项（HKCU）和安装目录；
    * -RemoveUserData 才会删除用户数据目录（*.team 备份也不再保留）；
    * 不触碰 HKLM、不删除服务器上的任何数据、不改网络设置。
  -DryRun 只打印计划，不删除任何文件/快捷方式/注册表项；沙箱测试使用
  -NoUninstallEntry、-StartMenuDir、-UserDataDir。
  便携版（未运行过 Install-SoundIsle.ps1 的解压目录）没有安装标记，默认拒绝删除，
  请直接手动删除该文件夹，或加 -Force 明确要求脚本删除。

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\Uninstall-SoundIsle.ps1

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\Uninstall-SoundIsle.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [string]$InstallDir = '',
    [string]$StartMenuDir = '',
    [string]$UserDataDir = '',
    [string]$RegistryPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SoundIsle',
    [switch]$NoUninstallEntry,
    [switch]$RemoveUserData,
    [switch]$Force,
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

function Assert-SafeTarget([string]$Path, [string]$Label) {
    $full = Get-FullPath $Path
    $leaf = Split-Path -Leaf $full
    $root = [System.IO.Path]::GetPathRoot($full)
    $forbidden = @(
        $root.TrimEnd('\'),
        $env:USERPROFILE,
        $env:LOCALAPPDATA,
        $env:APPDATA,
        [Environment]::GetFolderPath('Programs'),
        [Environment]::GetFolderPath('Desktop'),
        [Environment]::GetFolderPath('MyDocuments')
    )
    foreach ($f in $forbidden) {
        if ($f -and $full.TrimEnd('\') -ieq (Get-FullPath $f).TrimEnd('\')) {
            throw "拒绝删除危险路径（$Label）：$full"
        }
    }
    if (-not $leaf) { throw "拒绝删除危险路径（$Label）：$full" }
}

if (-not $InstallDir) {
    if (-not $PSScriptRoot) { throw '请用 -InstallDir 指定安装目录。' }
    $InstallDir = $PSScriptRoot
}
$InstallDir = Get-FullPath $InstallDir
if (-not $StartMenuDir) { $StartMenuDir = [Environment]::GetFolderPath('Programs') }
$StartMenuDir = Get-FullPath $StartMenuDir
if (-not $UserDataDir) { $UserDataDir = Join-Path $env:LOCALAPPDATA 'SoundIsle' }
$UserDataDir = Get-FullPath $UserDataDir
Assert-SafeTarget $InstallDir '安装目录'

$markerPath = Join-Path $InstallDir '.soundisle-install.json'
$hasMarker = Test-Path -LiteralPath $markerPath -PathType Leaf
$dirExists = Test-Path -LiteralPath $InstallDir -PathType Container

Write-Host "音岛 SoundIsle 卸载"
Write-Host "  安装目录：$InstallDir"

if ($dirExists -and -not $hasMarker -and -not $Force) {
    throw "该目录没有安装标记，可能只是解压出来的便携版。便携版直接删除文件夹即可；如确认要让脚本删除此目录，请加 -Force。"
}

# 1) Running processes from the install directory.
$running = @(Get-Process -Name 'SoundIsle', 'SoundCore' -ErrorAction SilentlyContinue | Where-Object {
    try { $_.Path -and (Test-PathInside $_.Path $InstallDir) } catch { $false }
})
if ($running.Count -gt 0) {
    if ($Force) {
        Step "强制结束安装目录内的音岛进程（$($running.Count) 个）" {
            $running | ForEach-Object { try { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue } catch { } }
            Start-Sleep -Milliseconds 500
        }
    } else {
        throw "安装目录中的音岛正在运行，请先退出 SoundIsle / SoundCore 再卸载（或加 -Force 强制结束）。"
    }
}

# 2) Preserve *.team profiles (the app reads SoundIsle.team next to SoundIsle.exe).
if ($dirExists) {
    $teams = @(Get-ChildItem -LiteralPath $InstallDir -Filter '*.team' -File -ErrorAction SilentlyContinue)
    if ($teams.Count -gt 0) {
        if ($RemoveUserData) {
            Write-Host "  用户配置：$($teams.Count) 个 .team 将随 -RemoveUserData 一起删除"
        } else {
            $backup = Join-Path $UserDataDir ('team-backup-' + (Get-Date).ToString('yyyyMMdd-HHmmss'))
            Step "把 $($teams.Count) 个 .team 配置移动到 $backup" {
                New-Item -ItemType Directory -Path $backup -Force | Out-Null
                foreach ($t in $teams) {
                    Move-Item -LiteralPath $t.FullName -Destination (Join-Path $backup $t.Name) -Force
                }
                Write-Host "  已保留 $($teams.Count) 个 .team 到：$backup"
            }
        }
    }
}

# 3) Start-menu shortcut.
$shortcut = Join-Path $StartMenuDir 'SoundIsle 音岛.lnk'
if (Test-Path -LiteralPath $shortcut -PathType Leaf) {
    Step "删除开始菜单快捷方式 $shortcut" {
        Remove-Item -LiteralPath $shortcut -Force
        Write-Host "  已删除快捷方式：$shortcut"
    }
} else {
    Write-Host "  快捷方式：未找到（可能已删除或安装时跳过了）"
}

# 4) Per-user uninstall entry (HKCU only).
if ($NoUninstallEntry) {
    Write-Host "  卸载项：已跳过（-NoUninstallEntry）"
} elseif (Test-Path -LiteralPath $RegistryPath) {
    Step "删除当前用户卸载项（仅 HKCU）：$RegistryPath" {
        Remove-Item -LiteralPath $RegistryPath -Recurse -Force
        Write-Host "  已删除卸载项：$RegistryPath"
    }
} else {
    Write-Host "  卸载项：未找到（可能已删除或安装时跳过了）"
}

# 5) Install directory. If this script is running from inside it, Windows may keep
#    the script file open briefly; fall back to a short delayed rmdir.
if ($dirExists) {
    Step "删除安装目录 $InstallDir" {
        try {
            Remove-Item -LiteralPath $InstallDir -Recurse -Force -ErrorAction Stop
            Write-Host "  已删除安装目录：$InstallDir"
        } catch {
            $cmd = 'ping -n 3 127.0.0.1 >nul & rmdir /s /q "' + $InstallDir + '"'
            Start-Process -FilePath $env:ComSpec -ArgumentList '/d', '/c', $cmd -WindowStyle Hidden
            Write-Host "  安装目录中部分文件正被占用，将在脚本退出后自动完成删除：$InstallDir"
        }
    }
} else {
    Write-Host "  安装目录不存在，无需删除。"
}

# 6) Optional user data removal. Default is to keep it.
if ($RemoveUserData -and (Test-Path -LiteralPath $UserDataDir -PathType Container)) {
    Assert-SafeTarget $UserDataDir '用户数据目录'
    $leaf = Split-Path -Leaf $UserDataDir
    if ($leaf -ine 'SoundIsle') {
        throw "为安全起见，-RemoveUserData 只删除名为 SoundIsle 的用户数据目录；当前为：$UserDataDir"
    }
    Step "删除用户数据目录 $UserDataDir" {
        Remove-Item -LiteralPath $UserDataDir -Recurse -Force
        Write-Host "  已删除用户数据：$UserDataDir"
    }
} else {
    if (Test-Path -LiteralPath $UserDataDir -PathType Container) {
        if ($RemoveUserData -and $DryRun) {
            Write-Host "  [DryRun] 将删除用户数据目录：$UserDataDir"
        } else {
            Write-Host "  用户数据已保留：$UserDataDir（需要清理请重新运行并加 -RemoveUserData）"
        }
    } else {
        Write-Host "  用户数据：未发现 $UserDataDir"
    }
}

Write-Host ""
if ($DryRun) {
    Write-Host "以上为 -DryRun 计划：未删除任何文件、快捷方式或注册表项。"
} else {
    Write-Host "卸载完成。服务器上的房间、账号和数据未受任何影响。"
}
