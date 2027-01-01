#!/usr/bin/env node
// Create a TEMPORARY native package copy with ONLY LoopbackCapture.exe replaced
// by the test-only fake helper. The source package (clean rc.15 candidate) is
// hashed before/after and is never modified.
//
// Usage:
//   node scripts/e2e/fixtures/fake-loopback/prepare-package.mjs \
//     --source-package <clean rc.15 package dir> \
//     --destination <new temp dir> \
//     [--helper <FakeLoopbackCapture.exe>]
// Prints a JSON provenance object. Raw paths are printed for the caller only;
// do not commit them (use --out for sanitized evidence if needed).
import path from 'node:path';
import { prepareFakeNativePackage } from '../../lib/fake-loopback.mjs';

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
function argAll(name) {
  const out = [];
  process.argv.forEach((v, i) => { if (v === name && process.argv[i + 1]) out.push(process.argv[i + 1]); });
  return out;
}

try {
  const src = arg('--source-package', process.env.SOUNDISLE_NATIVE_CLEAN_PACKAGE || null);
  const dst = arg('--destination', null);
  const helper = arg('--helper', null);
  if (!src || !dst || !helper) {
    console.error('usage: prepare-package.mjs --source-package <dir> --destination <new dir> --helper <fake exe>');
    process.exit(2);
  }
  const prepared = await prepareFakeNativePackage({
    sourcePackage: path.resolve(src),
    destination: path.resolve(dst),
    helperExe: path.resolve(helper),
  });
  console.log(JSON.stringify(prepared, null, 2));
  process.exit(0);
} catch (e) {
  console.error('FAKE_LOOPBACK_PREPARE_FAILED', e?.message || e);
  process.exit(1);
}
