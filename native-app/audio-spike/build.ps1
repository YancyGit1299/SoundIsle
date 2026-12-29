# Builds the SoundIsle system-audio spike helpers with the .NET Framework 4.x csc.
# The optional Go FrameBridge prototype is built when go.exe is on PATH or -GoExe is given.
# Usage:
#   powershell -ExecutionPolicy Bypass -File native-app\audio-spike\build.ps1
#   powershell -ExecutionPolicy Bypass -File native-app\audio-spike\build.ps1 -GoExe C:\path\to\go.exe
param([switch]$Clean, [string]$GoExe = '')

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$src = Join-Path $root 'src'
$bin = Join-Path $root 'bin'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "csc.exe not found: $csc" }
if ($Clean -and (Test-Path $bin)) { Remove-Item -Recurse -Force $bin }
New-Item -ItemType Directory -Force -Path $bin | Out-Null

function Build-Exe([string]$name, [string[]]$sources) {
    $out = Join-Path $bin ($name + '.exe')
    $args = @('/nologo', '/target:exe', '/platform:x64', '/optimize+', '/codepage:65001', '/warn:4', ('/out:' + $out))
    $args += $sources | ForEach-Object { Join-Path $src $_ }
    Write-Host "[build] $name"
    & $csc @args
    if ($LASTEXITCODE -ne 0) { throw "csc failed for $name (exit $LASTEXITCODE)" }
    Write-Host ("[build] {0} -> {1} ({2} bytes)" -f $name, $out, (Get-Item $out).Length)
}

Build-Exe 'LoopbackCapture' @('AudioInterop.cs', 'LoopbackCapture.cs')
Build-Exe 'TonePlayer' @('AudioInterop.cs', 'TonePlayer.cs')

# Optional Go prototype: FrameBridge consumes the helper's stdout frames.
$go = $GoExe
if (-not $go) {
    $cmd = Get-Command go -ErrorAction SilentlyContinue
    if ($cmd) { $go = $cmd.Source }
}
if ($go -and (Test-Path $go)) {
    Write-Host '[build] FrameBridge (go)'
    Push-Location (Join-Path $root 'bridge')
    try {
        $env:GOOS = 'windows'; $env:GOARCH = 'amd64'; $env:CGO_ENABLED = '0'; $env:GOWORK = 'off'; $env:GOPROXY = 'off'
        & $go build -trimpath -buildvcs=false -ldflags '-s -w' -o (Join-Path $bin 'FrameBridge.exe') .
        if ($LASTEXITCODE -ne 0) { throw "go build failed for FrameBridge (exit $LASTEXITCODE)" }
    } finally {
        Pop-Location
    }
    Write-Host ("[build] FrameBridge -> {0} ({1} bytes)" -f (Join-Path $bin 'FrameBridge.exe'), (Get-Item (Join-Path $bin 'FrameBridge.exe')).Length)
} else {
    Write-Host '[build] go.exe not found on PATH (pass -GoExe <go.exe>); skipping optional FrameBridge'
}
Write-Host '[build] OK'
