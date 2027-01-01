#!/usr/bin/env node
// Build the test-only fake LoopbackCapture helper with .NET Framework 4.x csc.
// Usage: node scripts/e2e/fixtures/fake-loopback/build.mjs [--out <exe>] [--csc <csc.exe>]
// Default output: tests/browser/results/final/native-screen-sound/bin/FakeLoopbackCapture.exe
import { buildFakeLoopback, DEFAULT_HELPER_OUT } from '../../lib/fake-loopback.mjs';
import path from 'node:path';

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

try {
  const outPath = path.resolve(arg('--out', DEFAULT_HELPER_OUT));
  const csc = arg('--csc', process.env.SOUNDISLE_CSC || null);
  const built = await buildFakeLoopback({ outPath, csc });
  console.log(JSON.stringify(built, null, 2));
  process.exit(0);
} catch (e) {
  console.error('FAKE_LOOPBACK_BUILD_FAILED', e?.message || e);
  process.exit(1);
}
