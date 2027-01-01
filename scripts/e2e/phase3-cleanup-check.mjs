#!/usr/bin/env node
// Phase 3 post-run cleanup evidence: verifies no leftover SoundIsle SFU /
// Chrome processes, default harness ports free, and no NEW soundisle temp
// profile/state directories created since --since. Read-only; never kills
// processes or deletes files. Writes a privacy-safe JSON evidence file
// (no paths, usernames, command lines or IP literals).
//
// Usage: node scripts/e2e/phase3-cleanup-check.mjs --since <ISO time> --out <file> [--label WEB-SOAK-30M]
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, stat } from 'node:fs/promises';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const execFileAsync = promisify(execFile);
const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const sinceArg = arg('since', '');
const sinceMs = sinceArg ? Date.parse(sinceArg) : Date.now() - 60 * 60 * 1000;
const out = arg('out', 'tests/browser/results/phase3/cleanup-verification.json');
const label = arg('label', 'phase3');
const PORTS = [17839, 18080];
const UDP_PORTS = [17838];

async function listProcNames() {
  const script = "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); Get-Process | Where-Object { $_.ProcessName -match 'SoundIsle|chrome' } | ForEach-Object { '{0}|{1}' -f $_.ProcessName,$_.Id }";
  try {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 8000, windowsHide: true });
    return stdout.split(/\r?\n/).map(x => x.trim()).filter(Boolean).map(x => { const [name, pid] = x.split('|'); return { name, pid: Number(pid) || null }; });
  } catch (e) { return { error: String(e?.message || e).slice(0, 120) }; }
}
const tcpOpen = port => new Promise(resolve => {
  const s = createServer();
  s.once('error', () => resolve(true));
  s.listen({ port, host: '127.0.0.1', exclusive: true }, () => s.close(() => resolve(false)));
  setTimeout(() => { try { s.close(); } catch {} resolve(true); }, 700);
});
// IMPORTANT: never connect() to the SFU's TLS port for probing — a plain
// TCP connect/close makes the SFU log `http: TLS handshake error ... EOF`,
// which (during a harness run) is an unexpected stderr line and fails
// WEB-ERR-003 of the run being observed. This script is therefore intended to
// run ONLY when no harness/SFU run is active, and uses a non-connecting bind
// probe + the authoritative PowerShell endpoint query below.
const udpBusy = port => new Promise(resolve => {
  const s = createSocket({ type: 'udp4', reuseAddr: false });
  let done = false;
  const fin = v => { if (done) return; done = true; try { s.close(); } catch {} resolve(v); };
  s.once('error', () => fin(true));
  try { s.bind({ port, address: '127.0.0.1', exclusive: true }, () => fin(false)); } catch { fin(true); }
  setTimeout(() => fin(true), 700);
});

async function main() {
  const processes = await listProcNames();
  const ports = {};
  for (const p of PORTS) ports[`tcp${p}Busy`] = await tcpOpen(p);
  for (const p of UDP_PORTS) ports[`udp${p}Busy`] = await udpBusy(p);
  // Authoritative Windows endpoint query (catches wildcard binds that a
  // loopback-only probe may miss, and checks the SFU's UDP 17838 listener).
  try {
    const script = "Get-NetTCPConnection -State Listen -LocalPort 17839,18080 -ErrorAction SilentlyContinue | ForEach-Object { 'tcp|' + $_.LocalPort }; Get-NetUDPEndpoint -LocalPort 17838 -ErrorAction SilentlyContinue | ForEach-Object { 'udp|' + $_.LocalPort }";
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 8000, windowsHide: true });
    const seen = new Set(stdout.split(/\r?\n/).map(x => x.trim()).filter(Boolean));
    for (const p of PORTS) if (seen.has(`tcp|${p}`)) ports[`tcp${p}Busy`] = true;
    for (const p of UDP_PORTS) if (seen.has(`udp|${p}`)) ports[`udp${p}Busy`] = true;
    ports.query = 'node connect/listen probe OR PowerShell Get-NetTCPConnection/Get-NetUDPEndpoint';
  } catch { ports.query = 'node connect/listen probe only (PowerShell endpoint query failed)'; }
  const dir = tmpdir();
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const fresh = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (!/^soundisle-(v18-phase2|browser-qa)-/.test(e.name)) continue;
    try {
      const st = await stat(path.join(dir, e.name));
      if (st.mtimeMs >= sinceMs) fresh.push({ prefix: e.name.replace(/-[A-Za-z0-9]{6}$/, '-*'), mtime: new Date(st.mtimeMs).toISOString() });
    } catch {}
  }
  const procList = Array.isArray(processes) ? processes : [];
  const sfus = procList.filter(p => /SoundIsle/i.test(p.name));
  const chromes = procList.filter(p => /chrome/i.test(p.name));
  const portBusyFlags = Object.entries(ports).filter(([k]) => k.endsWith('Busy')).map(([, v]) => v === true);
  const result = {
    kind: 'soundisle.phase3.cleanup-verification', schemaVersion: '1.0', generatedAt: new Date().toISOString(),
    label, since: new Date(sinceMs).toISOString(),
    checks: {
      noSfuProcesses: sfus.length === 0, sfuProcessCount: sfus.length,
      noChromeProcesses: chromes.length === 0, chromeProcessCount: chromes.length,
      ports, portsFree: portBusyFlags.length > 0 && portBusyFlags.every(v => v === false),
      newTempDirsSince: fresh.length, tempDirsFresh: fresh,
    },
    processQueryError: Array.isArray(processes) ? null : processes.error,
    note: 'Read-only post-run check (does not kill/delete). Harness finish() also asserts SAFE-003: own Chrome/SFU/front door/relay stopped, temp profiles/state/downloads removed, ports free. Pre-existing soundisle temp dirs from earlier phases are not counted unless modified since --since. No command lines/paths/usernames are stored.',
  };
  result.ok = result.checks.noSfuProcesses && result.checks.noChromeProcesses && result.checks.portsFree && result.checks.newTempDirsSince === 0 && !result.processQueryError;
  await mkdir(path.dirname(path.resolve(out)), { recursive: true });
  await writeFile(path.resolve(out), JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}
main().catch(e => { console.error('cleanup check failed:', e?.message || e); process.exitCode = 2; });
