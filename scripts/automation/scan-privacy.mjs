#!/usr/bin/env node
// Privacy scan for machine-readable automation evidence (JSON artifacts).
// Uses the same rules as the unified result writer, plus a check for the local
// OS account name. Loopback address literals are not allowed in committed
// machine evidence either: runners store "loopback only" instead of an IP.
// Chrome version strings such as 159.0.8154.113 are not IPv4 and pass.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { privacyFindings } from './lib/result.mjs';

const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
const outFile = outAt >= 0 ? args[outAt + 1] : null;
const files = args.filter((a, i) => !a.startsWith('--') && !(outAt >= 0 && i === outAt + 1));
if (!files.length) {
  console.error('usage: node scripts/automation/scan-privacy.mjs <evidence.json> [...] [--out report.json]');
  process.exit(2);
}
const username = userInfo().username;
const report = { kind: 'soundisle.automation.privacy-scan', rules: 'see scripts/automation/lib/result.mjs privacyFindings + local OS account name', files: [], ok: true };
for (const file of files) {
  const body = readFileSync(file, 'utf8');
  let parsed;
  try { parsed = JSON.parse(body); } catch (e) {
    report.files.push({ file: path.basename(file), bytes: statSync(file).size, sha256: createHash('sha256').update(body).digest('hex'), findings: [{ path: '$', kind: `invalid-json: ${e.message}` }] });
    report.ok = false;
    continue;
  }
  const findings = privacyFindings(parsed);
  if (username && username.length >= 3) {
    const re = new RegExp(`(?<![A-Za-z0-9])${username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'gi');
    const count = (body.match(re) || []).length;
    if (count) findings.push({ path: '$', kind: 'local-username', count });
  }
  if (findings.length) report.ok = false;
  report.files.push({ file: path.basename(file), bytes: statSync(file).size, sha256: createHash('sha256').update(body).digest('hex'), findings });
}
const body = JSON.stringify(report, null, 2) + '\n';
if (outFile) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(outFile, body, 'utf8');
  console.log(`privacy scan: ${report.ok ? 'PASS' : 'FINDINGS'} (${files.length} files) -> ${outFile}`);
} else {
  console.log(body);
}
process.exitCode = report.ok ? 0 : 1;
