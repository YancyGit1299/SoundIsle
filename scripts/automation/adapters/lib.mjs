// Shared helpers for SoundIsle unified-result evidence adapters.
//
// Adapters are pure reporting/conversion infrastructure: they read already
// recorded clean-gate evidence and emit `soundisle.automation.result` envelopes
// through scripts/automation/lib/result.mjs. They never run browsers, SFU,
// native binaries, soaks or devices, and they never edit source evidence.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  addUnverified, createResult, exitCodeForStatus, finalizeResult, privacyFindings,
  sanitizeErrorText, validateResult, writeResult,
} from '../lib/result.mjs';

export const ADAPTERS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(ADAPTERS_DIR, '../../..');
export const DEFAULT_FINAL_DIR = path.join(REPO_ROOT, 'tests/browser/results/final');
export const DEFAULT_ENVELOPES_DIR = path.join(DEFAULT_FINAL_DIR, 'envelopes');
export const NATIVE_EVIDENCE_DIRNAME = 'audio-native-soak-20270101';
// Delivery layout: <delivery-root>/web-v16-fix (this repo) and
// <delivery-root>/default-workspace/native-app (native candidate repo).
// Native artifact paths are recorded relative to the default-workspace root
// (e.g. native-app/qa/evidence/...), matching how existing evidence is cited.
// Callers can override evidence locations with --native-repo /
// --native-evidence; nothing here reads the current git HEAD of this repo.
export const DELIVERY_ROOT = path.resolve(REPO_ROOT, '..');
export const NATIVE_WORKSPACE_DIR = path.join(DELIVERY_ROOT, 'default-workspace');
export const DEFAULT_NATIVE_REPO = path.join(NATIVE_WORKSPACE_DIR, 'native-app');
export const DEFAULT_NATIVE_EVIDENCE = path.join(DEFAULT_NATIVE_REPO, 'qa', 'evidence', NATIVE_EVIDENCE_DIRNAME);

export { addUnverified, createResult, finalizeResult, privacyFindings, sanitizeErrorText, validateResult };

export function toPosix(value) {
  return String(value).replace(/\\/g, '/');
}

export function camelKey(raw) {
  return String(raw).replace(/-([a-zA-Z0-9])/g, (_, c) => c.toUpperCase());
}

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (typeof token !== 'string' || !token.startsWith('--')) { out._.push(token); continue; }
    const eq = token.indexOf('=');
    if (eq > 0) { out[camelKey(token.slice(2, eq))] = token.slice(eq + 1); continue; }
    const key = camelKey(token.slice(2));
    if (key.startsWith('no') && key.length > 2 && key[2] === key[2].toUpperCase()) {
      // --no-foo -> { noFoo: true }; callers check args.noFoo.
      out[key] = true;
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !(typeof next === 'string' && next.startsWith('--'))) { out[key] = next; i++; }
    else out[key] = true;
  }
  return out;
}

export function isMain(metaUrl) {
  return Boolean(process.argv[1]) && metaUrl === pathToFileURL(path.resolve(process.argv[1])).href;
}

export function isMainModule() {
  return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

export function cliValue(args, ...keys) {
  for (const key of keys) {
    const value = args[key];
    if (value !== undefined && value !== true) return value;
  }
  return undefined;
}

export function cliBool(args, ...keys) {
  for (const key of keys) {
    if (args[key] === true) return true;
    if (typeof args[key] === 'string') return !/^(?:0|false|no)$/i.test(args[key]);
    if (args[key] === false) return false;
  }
  return undefined;
}

export function resolveFrom(base, value) {
  if (!value) return value;
  return path.isAbsolute(value) ? path.resolve(value) : path.resolve(base, value);
}

export function readTextFile(file) {
  return readFileSync(file, 'utf8');
}

export function readJsonFile(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); }
  catch (error) { throw new Error(`cannot read JSON evidence ${labelPath(file)}: ${error.message}`); }
  try { return JSON.parse(text); }
  catch (error) { throw new Error(`invalid JSON evidence ${labelPath(file)}: ${error.message}`); }
}

export function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function parseDirty(value, fallback = []) {
  if (value === undefined || value === null) return [...(fallback || [])];
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  const text = String(value).trim();
  if (!text || /^(?:none|clean|\[\])$/i.test(text)) return [];
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
    } catch { /* fall through to comma split */ }
  }
  return text.split(',').map(s => s.trim()).filter(Boolean);
}

export function gitSnapshotFromArgs(args, { prefix = '', fallback = {} } = {}) {
  const p = prefix ? `${prefix}` : '';
  const pick = key => args[key] !== undefined && args[key] !== true ? args[key] : undefined;
  const head = pick(`${p}Head`) ?? pick('head') ?? fallback.head ?? 'unknown';
  const branch = pick(`${p}Branch`) ?? pick('branch') ?? fallback.branch ?? 'unknown';
  const dirty = parseDirty(pick(`${p}Dirty`) ?? pick('dirty'), fallback.dirty || []);
  return { branch: String(branch), head: String(head), dirty };
}

export function artifactPathFor(file) {
  const abs = path.resolve(file);
  const relRepo = path.relative(REPO_ROOT, abs);
  if (relRepo && !relRepo.startsWith('..') && !path.isAbsolute(relRepo)) return toPosix(relRepo);
  const relWorkspace = path.relative(NATIVE_WORKSPACE_DIR, abs);
  if (relWorkspace && !relWorkspace.startsWith('..') && !path.isAbsolute(relWorkspace)) return toPosix(relWorkspace);
  return `evidence/${toPosix(path.basename(abs))}`;
}

export function labelPath(file) {
  if (!file) return '<none>';
  const abs = path.resolve(file);
  const relRepo = path.relative(REPO_ROOT, abs);
  if (relRepo && !relRepo.startsWith('..') && !path.isAbsolute(relRepo)) return toPosix(relRepo);
  const relWorkspace = path.relative(NATIVE_WORKSPACE_DIR, abs);
  if (relWorkspace && !relWorkspace.startsWith('..') && !path.isAbsolute(relWorkspace)) return toPosix(relWorkspace);
  return path.basename(abs);
}

// Create a normalized artifact from an existing evidence file. Artifact paths
// are repository/workspace relative and never local absolute paths.
export function makeArtifact(file, { kind, description, redacted } = {}, { requireExists = true } = {}) {
  if (!file) {
    if (requireExists) throw new Error(`artifact source path missing for kind ${kind}`);
    return null;
  }
  const abs = path.resolve(file);
  if (!existsSync(abs)) {
    if (requireExists) throw new Error(`artifact file not found (${kind}): ${labelPath(abs)}`);
    return null;
  }
  return {
    kind: String(kind || 'evidence'),
    path: artifactPathFor(abs),
    sha256: sha256File(abs),
    ...(redacted !== undefined ? { redacted: !!redacted } : {}),
    ...(description ? { description: String(description) } : {}),
  };
}

export function makeArtifacts(entries, { requireExists = true } = {}) {
  const out = [];
  for (const entry of entries) {
    if (!entry) continue;
    const artifact = makeArtifact(entry.file, entry, { requireExists: entry.requireExists ?? requireExists });
    if (artifact) out.push(artifact);
  }
  return out;
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const LONG_HEX_RE = /(?<![0-9A-Fa-f.])[0-9A-Fa-f]{32,}(?![0-9A-Fa-f])/g;

// Sanitize free text that enters an envelope: redact raw track/route/device
// identifiers (UUIDs and long hex ids), IP addresses, local filesystem paths and
// token-like secrets. Deliberately keeps ordinary decimal measurements intact.
export function sanitizeFreeText(value, { max = 1200 } = {}) {
  let text = typeof value === 'string' ? value : (value === undefined || value === null ? '' : JSON.stringify(value));
  text = text.replace(UUID_RE, '<redacted-id>').replace(LONG_HEX_RE, '<redacted-id>');
  return sanitizeErrorText(text, { max });
}

export function sanitizeScalar(value) {
  if (typeof value === 'string') return sanitizeFreeText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  return undefined;
}

export function assertPrivacyClean(result, label = 'result') {
  const findings = privacyFindings(result);
  if (findings.length) {
    throw new Error(`${label} privacy check failed: ${findings.slice(0, 10).map(f => `${f.path}(${f.kind})`).join(', ')}`);
  }
  return true;
}

export function outputDirFromArgs(args, fallback = DEFAULT_ENVELOPES_DIR) {
  const explicit = cliValue(args, 'outDir', 'out');
  if (explicit) return resolveFrom(REPO_ROOT, explicit);
  return fallback;
}

export function writeEnvelope(result, fileName, { outDir = DEFAULT_ENVELOPES_DIR, label } = {}) {
  validateResult(result);
  assertPrivacyClean(result, label || fileName);
  const target = path.join(outDir, fileName);
  const written = writeResult(result, target);
  return { ...written, file: written.path, fileLabel: labelPath(written.path) };
}

export function reportWritten(result, written, adapterName = 'adapter') {
  console.log(`[${adapterName}] ${result.suiteId}${result.scenarioId ? '/' + result.scenarioId : ''}: status=${result.status} assertions=${result.summary.assertionsPassed}/${result.summary.assertionsTotal} failed=${result.summary.assertionsFailed} skipped=${result.summary.assertionsSkipped} gate.eligible=${result.gate.eligible} humanListening=${result.gate.humanListening}`);
  console.log(`[${adapterName}] wrote ${written.fileLabel} (${written.bytes} bytes, sha256 ${written.sha256})`);
}

export function finishAdapter(result, fileName, args, adapterName) {
  const outDir = outputDirFromArgs(args);
  const written = writeEnvelope(result, fileName, { outDir });
  reportWritten(result, written, adapterName);
  process.exitCode = exitCodeForStatus(result.status);
  return written;
}

export function runAdapterMain(adapterName, build) {
  Promise.resolve()
    .then(() => build(parseArgs(process.argv.slice(2))))
    .catch(error => {
      console.error(`[${adapterName}] ERROR: ${error?.stack || error}`);
      process.exitCode = 2;
    });
}

// ---- Package projections (privacy-safe subsets of package audit evidence) ----

export function webPackageFromAudit(audit, { auditFile } = {}) {
  if (!audit || typeof audit !== 'object') return null;
  const tgz = audit.tgz || {};
  const pkg = {
    ecosystem: 'web',
    name: 'SoundIsle Web',
    version: audit.version ?? null,
    packageDir: audit.packageDir ?? null,
    archive: {
      kind: 'tgz',
      path: tgz.file ?? null,
      bytes: tgz.bytes ?? null,
      sha256: tgz.sha256 ?? null,
    },
    builtFrom: {
      branch: audit.git?.branch ?? 'unknown',
      head: audit.git?.head ?? 'unknown',
      dirty: Array.isArray(audit.git?.dirty) ? [...audit.git.dirty] : [],
    },
    auditChecks: audit.checks ? { ...audit.checks } : null,
    deploymentPerformed: audit.deployment?.performed === true,
    deploymentNote: audit.deployment?.note ?? 'Package built/audited only; not deployed.',
  };
  if (auditFile && existsSync(auditFile)) {
    pkg.audit = { path: artifactPathFor(auditFile), sha256: sha256File(auditFile) };
  }
  return pkg;
}

export function nativePackageFromAudit(audit, { auditFile, verifyFile, soakSummary } = {}) {
  if (!audit || typeof audit !== 'object') return null;
  const zip = audit.zip || {};
  const binaries = {};
  for (const [name, info] of Object.entries(audit.binaries || {})) {
    binaries[name] = { bytes: info?.bytes ?? null, sha256: info?.sha256 ?? null };
  }
  const pkg = {
    ecosystem: 'native',
    name: 'SoundIsle Windows portable',
    version: audit.version ?? null,
    archive: {
      kind: 'zip',
      path: zip.releaseCopy ?? zip.path ?? null,
      bytes: zip.bytes ?? null,
      sha256: zip.sha256 ?? null,
    },
    binaries,
    build: {
      sourceCommit: audit.build?.sourceCommit ?? null,
      builtAtUtc: audit.build?.builtAtUtc ?? null,
      sourceTrackedDirty: audit.build?.nativeAppTrackedDirty ?? null,
      sourceTreeSha256: audit.build?.sourceTreeSha256 ?? null,
    },
    verifyPackage: audit.verifyPackage ? {
      ok: audit.verifyPackage.ok === true,
      errors: Array.isArray(audit.verifyPackage.errors) ? [...audit.verifyPackage.errors] : [],
      bytes: audit.verifyPackage.bytes ?? null,
      files: audit.verifyPackage.files ?? null,
      version: audit.verifyPackage.version ?? null,
    } : null,
    cleanGateRelationship: audit.cleanGateRelationship ? {
      cleanGatePackage: audit.cleanGateRelationship.cleanGatePackage ?? null,
      cleanGateSoundCoreSha256: audit.cleanGateRelationship.cleanGateSoundCoreSha256 ?? null,
      sameSourceTree: audit.cleanGateRelationship.sameSourceTree === true,
      soundCoreIdentical: audit.cleanGateRelationship.soundCoreIdentical === true,
      note: audit.cleanGateRelationship.note ?? null,
    } : null,
    deploymentPerformed: audit.deployment?.performed === true,
    deploymentNote: audit.deployment?.note ?? 'ZIP copied for delivery only; no deploy/install executed.',
  };
  if (auditFile && existsSync(auditFile)) pkg.audit = { path: artifactPathFor(auditFile), sha256: sha256File(auditFile) };
  if (verifyFile && existsSync(verifyFile)) pkg.verification = { path: artifactPathFor(verifyFile), sha256: sha256File(verifyFile) };
  if (soakSummary?.package) {
    pkg.soakRun = {
      version: soakSummary.package.version ?? null,
      soundCoreSha256: soakSummary.package.soundCoreSha256 ?? null,
      serverSha256: soakSummary.package.serverSha256 ?? null,
      testBinarySha256: soakSummary.package.testBinarySha256 ?? null,
      soakTestSource: soakSummary.package.soakTestSource ?? null,
    };
  }
  return pkg;
}

export function nativePackageFromSoak(summary) {
  const p = summary?.package;
  if (!p) return null;
  return {
    ecosystem: 'native',
    name: 'SoundIsle Windows portable (soak run)',
    version: p.version ?? null,
    binaries: {
      SoundCore: { sha256: p.soundCoreSha256 ?? null },
      Server: { sha256: p.serverSha256 ?? null },
      SoakTestBinary: { sha256: p.testBinarySha256 ?? null },
    },
    soakTestSource: p.soakTestSource ?? null,
  };
}

export const NATIVE_UNVERIFIED = Object.freeze({
  'real-device-listening': {
    id: 'real-device-listening',
    area: '真实耳机/扬声器听感与真实设备',
    reason: '自动化不含真实耳机、扬声器、蓝牙、声学回声或 AGC/降噪听感验收。',
  },
  'production-room': {
    id: 'production-room',
    area: '生产固定 club 房间/真实公网',
    reason: '自动化仅使用本机本地 SFU，未进入生产房间或真实公网。',
  },
  'real-system-sound-capture': {
    id: 'real-system-sound-capture',
    area: '真实系统声音捕获/LoopbackCapture helper',
    reason: '未运行真实系统声音采集；mic-only smoke 明确跳过，soak 仅覆盖 fake-engine/设备注入，真实系统声音捕获未验证。',
  },
  'real-devices-and-hardware': {
    id: 'real-devices-and-hardware',
    area: '真实麦克风/扬声器/蓝牙/USB/声卡与混音器',
    reason: '测试使用 --simulate、fake capture/WAV、fake engine 与注入设备；真实声卡、USB/蓝牙热插拔与硬件混音路径未验证。',
  },
  'real-network-wan': {
    id: 'real-network-wan',
    area: '真实公网/WAN/NAT/TURN/防火墙',
    reason: '本地回环 SFU + 本机回环网络；真实公网丢包/抖动、NAT/TURN 与防火墙未验证。',
  },
  'real-winforms-ui': {
    id: 'real-winforms-ui',
    area: '真实 WinForms UI 点击/布局/视觉',
    reason: 'C# 测试仅编译并运行纯规则控制台测试，不创建窗口、不点击 UI；真实 WinForms 界面未验证。',
  },
  'production-deployment': {
    id: 'production-deployment',
    area: '生产部署/上线/安装器执行',
    reason: '候选包只构建与审计，未部署、未打标签、未执行安装器；生产保持原版本。',
  },
});

export function nativeUnverified(ids) {
  const out = [];
  for (const id of ids) {
    if (NATIVE_UNVERIFIED[id]) out.push({ ...NATIVE_UNVERIFIED[id] });
    else if (id === 'real-network') out.push({ ...NATIVE_UNVERIFIED['real-network-wan'] });
    else if (id === 'real-winforms-ui') out.push({ ...NATIVE_UNVERIFIED['real-winforms-ui'] });
    else if (id === 'real-system-sound-capture') out.push({ ...NATIVE_UNVERIFIED['real-system-sound-capture'] });
    else if (id === 'real-device-listening') out.push({ ...NATIVE_UNVERIFIED['real-device-listening'] });
    else if (id === 'production-deployment') out.push({ ...NATIVE_UNVERIFIED['production-deployment'] });
    else out.push({ id, area: id, reason: '未在本轮自动化中验证（原始证据 unverified 列表记录）。' });
  }
  return out;
}

export function dedupeUnverified(items) {
  const seen = new Set();
  const out = [];
  for (const item of items || []) {
    if (!item || !item.id) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function mergeUnverified(base = [], extra = []) {
  return dedupeUnverified([...(base || []), ...(extra || [])]);
}

export function requireBoolean(value, label) {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean in raw evidence (got ${typeof value})`);
  return value;
}

export function padNumber(n, width = 3) {
  return String(n).padStart(width, '0');
}
