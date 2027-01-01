#!/usr/bin/env node
// Package audit evidence -> unified result envelopes:
//   web.package-audit.json     from tests/browser/results/phase5/web-package-audit.json
//   native.package-audit.json  from native final-package-audit.json + final-package-verify.json
//
// Every assertion is a real boolean/hash-chain check present in the raw audit
// JSON (no invented checks or counts). Package objects are projections of the
// audit; deployment is explicitly not performed. Read-only: nothing is built,
// deployed, installed or executed.
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_NATIVE_EVIDENCE, REPO_ROOT, artifactPathFor, cliValue, createResult, dedupeUnverified,
  finishAdapter, isMain, makeArtifact, nativePackageFromAudit, nativeUnverified, readJsonFile, resolveFrom,
  runAdapterMain, sanitizeFreeText, webPackageFromAudit,
} from './lib.mjs';
import { DEFAULT_UNVERIFIED, exitCodeForStatus, recordAssertion, finalizeResult } from '../lib/result.mjs';

const ADAPTER = 'package-audit-to-result';
export const WEB_PACKAGE_ENVELOPE = 'web.package-audit.json';
export const NATIVE_PACKAGE_ENVELOPE = 'native.package-audit.json';

const CHECK_LABELS = Object.freeze({
  sha256sumsVerify: 'SHA256SUMS inside the web package verifies',
  siteMatchesPackage: 'site/ files match the packaged web files',
  soakRunWebFilesMatch: '30m soak run webFiles match the packaged web files',
  containsUpdateScript: 'package contains the update script',
  containsInstallBeta: 'package contains install-beta script',
  noDeployPerformed: 'no deployment was performed',
});

function humanize(key) {
  return String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^./, c => c.toUpperCase());
}

function webCheckSupport(key, audit) {
  switch (key) {
    case 'sha256sumsVerify': return `sha256sums.entries=${audit.sha256sums?.entries ?? 'null'} allOk=${JSON.stringify(audit.sha256sums?.allOk)}`;
    case 'siteMatchesPackage': return `siteMatch.entries=${audit.siteMatch?.entries?.length ?? 'null'} allOk=${JSON.stringify(audit.siteMatch?.allOk)}`;
    case 'soakRunWebFilesMatch': return `soak30mBinding.entries=${audit.soak30mBinding?.entries?.length ?? 'null'} allOk=${JSON.stringify(audit.soak30mBinding?.allOk)}`;
    case 'containsUpdateScript': return `tarMembers=${audit.tarMembers?.length ?? 'null'}`;
    case 'containsInstallBeta': return `tarMembers=${audit.tarMembers?.length ?? 'null'}`;
    case 'noDeployPerformed': return `deployment.performed=${JSON.stringify(audit.deployment?.performed)}`;
    default: return '';
  }
}

export function buildWebPackageAuditResult({
  audit,
  auditFile = null,
  git = null,
  startedAt = null,
  finishedAt = null,
} = {}) {
  if (!audit || typeof audit !== 'object') throw new Error('web package audit JSON is required');
  const rawGit = {
    branch: audit.git?.branch || 'unknown',
    head: audit.git?.head || 'unknown',
    dirty: Array.isArray(audit.git?.dirty) ? [...audit.git.dirty] : [],
  };
  const effectiveGit = git || rawGit;
  const started = startedAt || audit.generatedAt || new Date();
  const finished = finishedAt || audit.generatedAt || started;
  const checks = audit.checks && typeof audit.checks === 'object' && !Array.isArray(audit.checks) ? audit.checks : null;

  const unverified = dedupeUnverified([
    ...DEFAULT_UNVERIFIED,
    ...nativeUnverified(['production-deployment']),
    {
      id: 'real-5-person-room',
      area: '真实 5 人房间',
      reason: '包审计只绑定包哈希与已记录的 clean-gate soak/e2e 证据；未额外运行真实 5 人房间或生产部署。',
    },
  ]);

  const result = createResult({
    suiteId: 'web.package-audit',
    title: `SoundIsle Web package audit — ${audit.version ?? 'unknown version'} (hash/content checks mapped)`,
    tier: 'release',
    git: effectiveGit,
    environment: {
      evidenceKind: 'web package audit (build/audit only; not deployed)',
      kind: audit.kind ?? null,
      schemaVersion: audit.schemaVersion ?? null,
      generatedAt: audit.generatedAt ?? null,
      version: audit.version ?? null,
      packageDir: audit.packageDir ?? null,
      pythonBuild: audit.pythonBuild ? sanitizeFreeText(audit.pythonBuild, { max: 300 }) : null,
      packageFiles: Array.isArray(audit.files) ? audit.files.length : null,
      tarMembers: Array.isArray(audit.tarMembers) ? audit.tarMembers.length : null,
      aggregates: {
        sha256sums: { entries: audit.sha256sums?.entries ?? null, allOk: audit.sha256sums?.allOk ?? null },
        siteMatch: { entries: audit.siteMatch?.entries?.length ?? null, allOk: audit.siteMatch?.allOk ?? null },
        soak30mBinding: { entries: audit.soak30mBinding?.entries?.length ?? null, allOk: audit.soak30mBinding?.allOk ?? null },
      },
      deployment: audit.deployment ? { performed: audit.deployment.performed === true, note: sanitizeFreeText(audit.deployment.note ?? '', { max: 300 }) } : null,
      rawUnverified: Array.isArray(audit.unverified) ? [...audit.unverified] : [],
    },
    scope: {
      evidenceLevels: ['unit'],
      productionTouched: false,
      realListening: false,
      syntheticAudio: false,
      realMicrophone: false,
      realSpeaker: false,
      realBluetooth: false,
      realNetwork: false,
      humanTest: false,
      productionRoomTouched: false,
      faultInjection: [],
      notes: 'Read-only package hash/content audit. No browser, audio device, network, deployment or installation is performed.',
    },
    criteria: {
      rawEvidence: { file: auditFile ? artifactPathFor(auditFile) : 'web-package-audit.json', checks: checks ? Object.keys(checks).length : 0, version: audit.version ?? null },
      aggregates: {
        sha256sumsAllOk: audit.sha256sums?.allOk ?? null,
        siteMatchAllOk: audit.siteMatch?.allOk ?? null,
        soak30mBindingAllOk: audit.soak30mBinding?.allOk ?? null,
      },
      deployment: audit.deployment ?? null,
      mapping: 'one assertion per raw audit.checks boolean (6 on clean evidence) plus explicit failure assertions only when aggregate/raw-state integrity is inconsistent or the git tree is dirty. Aggregate flags are cross-checked against the corresponding per-check booleans.',
      note: 'Derived from tests/browser/results/phase5/web-package-audit.json; package built/audited only and not deployed. No audit check was rerun by the adapter.',
    },
    startedAt: started,
    unverified,
    assertions: [],
    rounds: [],
    artifacts: [],
    package: webPackageFromAudit(audit, { auditFile }),
    gateRequired: true,
  });

  if (!checks || !Object.keys(checks).length) {
    recordAssertion(result, {
      id: 'WEB-PKG-NO-CHECKS', category: 'web-package-audit',
      name: 'Raw web package audit contains checks', status: 'fail', severity: 'blocker', required: true,
      detail: 'web-package-audit.json has no checks object/entries; an empty audit cannot pass.',
      roundId: null, evidence: [auditFile ? artifactPathFor(auditFile) : 'web-package-audit.json'],
    });
  } else {
    for (const [key, value] of Object.entries(checks)) {
      const ok = value === true;
      const support = webCheckSupport(key, audit);
      recordAssertion(result, {
        id: `WEB-PKG-${String(key).replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/[^A-Za-z0-9]+/g, '-').toUpperCase()}`,
        category: 'web-package-audit',
        name: CHECK_LABELS[key] || humanize(key),
        status: ok ? 'pass' : 'fail',
        severity: 'blocker',
        required: true,
        detail: `raw audit.checks.${key}=${JSON.stringify(value)}${support ? `; ${support}` : ''}`,
        roundId: null,
        evidence: [`${auditFile ? artifactPathFor(auditFile) : 'web-package-audit.json'}#checks.${key}`],
      });
    }
  }

  const addFail = (id, name, detail) => recordAssertion(result, {
    id, category: 'web-package-audit-integrity', name, status: 'fail', severity: 'blocker', required: true,
    detail: sanitizeFreeText(detail, { max: 1200 }), roundId: null,
    evidence: [auditFile ? artifactPathFor(auditFile) : 'web-package-audit.json'],
  });
  const pairs = [
    ['sha256sums', 'sha256sumsVerify', audit.sha256sums?.allOk],
    ['siteMatch', 'siteMatchesPackage', audit.siteMatch?.allOk],
    ['soak30mBinding', 'soakRunWebFilesMatch', audit.soak30mBinding?.allOk],
  ];
  for (const [aggregateName, checkName, aggregateOk] of pairs) {
    if (aggregateOk === false && checks && checks[checkName] === true) {
      addFail(`WEB-PKG-AGGREGATE-${aggregateName.toUpperCase()}`, `Aggregate ${aggregateName}.allOk agrees with audit.checks.${checkName}`, `${aggregateName}.allOk=false but audit.checks.${checkName}=true; aggregate/check contradiction must not pass`);
    }
  }
  if (audit.deployment?.performed === true) {
    addFail('WEB-PKG-DEPLOYMENT-PERFORMED', 'Web package was not deployed', 'audit.deployment.performed=true; deployment is out of scope for this release audit and must not be presented as an audited non-deployment');
  }
  if (effectiveGit.dirty && effectiveGit.dirty.length) {
    addFail('WEB-PKG-GIT-DIRTY', 'Web package audit git snapshot is clean', `effective git.dirty=${JSON.stringify(effectiveGit.dirty)}; package audit must be bound to a clean tree`);
  }

  result.artifacts = auditFile
    ? [makeArtifact(auditFile, { kind: 'web-package-audit', description: 'Raw web package audit: checks, aggregate hashes/site/soak bindings, deployment state.' }, { requireExists: false })].filter(Boolean)
    : [];
  return finalizeResult(result, {
    finishedAt: finished,
    durationMs: 0,
    cleanup: { applicable: false, note: 'Read-only hash/content audit; no service, process, browser or device was started by the adapter.' },
  });
}

function nativeUnverifiedFromAudit(audit) {
  const ids = Array.isArray(audit?.unverified) ? audit.unverified : [];
  return dedupeUnverified([
    ...DEFAULT_UNVERIFIED,
    ...nativeUnverified(ids),
    ...(ids.includes('production-deployment') ? [] : nativeUnverified(['production-deployment'])),
  ]);
}

export function buildNativePackageAuditResult({
  audit,
  verify,
  auditFile = null,
  verifyFile = null,
  soakSummary = null,
  soakSummaryFile = null,
  git = null,
  expectZipSha256 = null,
  expectSoundCoreSha256 = null,
  startedAt = null,
  finishedAt = null,
} = {}) {
  if (!audit || typeof audit !== 'object') throw new Error('native final-package-audit.json is required');
  if (!verify || typeof verify !== 'object') throw new Error('native final-package-verify.json is required');
  const fallbackGit = {
    branch: git?.branch || 'unknown',
    head: git?.head || audit.build?.sourceCommit || 'unknown',
    dirty: Array.isArray(git?.dirty) ? git.dirty : (audit.build?.nativeAppTrackedDirty === true ? ['native-app (tracked dirty per audit)'] : []),
  };
  const effectiveGit = git || fallbackGit;
  const started = startedAt || audit.generatedAt || new Date();
  const finished = finishedAt || audit.generatedAt || started;
  const auditLabel = auditFile ? artifactPathFor(auditFile) : 'final-package-audit.json';
  const verifyLabel = verifyFile ? artifactPathFor(verifyFile) : 'final-package-verify.json';
  const soakLabel = soakSummaryFile ? artifactPathFor(soakSummaryFile) : 'native-soak-30m-summary.json';
  const binaries = audit.binaries || {};
  const zipSums = verify.zip?.sha256sums || {};
  const dirSums = verify.directory?.sha256sums || {};
  const buildInfo = verify.zip?.build_info || verify.directory?.build_info || {};
  const binaryFileMap = { SoundCore: 'SoundCore.exe', SoundIsle: 'SoundIsle.exe', LoopbackCapture: 'LoopbackCapture.exe' };

  const result = createResult({
    suiteId: 'native.package-audit',
    title: `SoundIsle Native package audit — ${audit.version ?? 'unknown version'} (ZIP/SoundCore hash-chain and verification mapped)`,
    tier: 'release',
    git: effectiveGit,
    environment: {
      evidenceKind: 'native final package audit + verification (built/audited only; not deployed)',
      version: audit.version ?? null,
      build: {
        sourceCommit: audit.build?.sourceCommit ?? null,
        builtAtUtc: audit.build?.builtAtUtc ?? null,
        sourceTreeSha256: audit.build?.sourceTreeSha256 ?? null,
        nativeAppTrackedDirty: audit.build?.nativeAppTrackedDirty ?? null,
      },
      zip: {
        path: audit.zip?.releaseCopy ?? audit.zip?.path ?? null,
        bytes: audit.zip?.bytes ?? null,
        sha256: audit.zip?.sha256 ?? null,
        releaseCopySha256: audit.zip?.releaseCopySha256 ?? null,
        files: verify.zip?.files ?? null,
        verifiedSha256: verify.zip?.sha256 ?? null,
        verifiedBytes: verify.zip?.bytes ?? null,
        verifiedVersion: verify.zip?.version ?? null,
      },
      directory: {
        files: verify.directory?.files ?? null,
        version: verify.directory?.version ?? null,
        path: verify.directory?.path ? sanitizeFreeText(String(verify.directory.path).replace(/\\/g, '/'), { max: 200 }) : null,
      },
      verify: {
        ok: verify.ok === true,
        errors: Array.isArray(verify.errors) ? verify.errors.length : null,
        checks: Array.isArray(verify.checks) ? verify.checks.length : null,
      },
      buildInfoInPackage: {
        version: buildInfo.version ?? null,
        sourceTreeSha256: buildInfo.source?.tree_sha256 ?? null,
        gitCommit: buildInfo.source?.git?.commit ?? null,
        nativeAppTrackedDirty: buildInfo.source?.git?.native_app_tracked_dirty ?? null,
      },
      binaries: Object.fromEntries(Object.entries(binaries).map(([name, info]) => [name, { bytes: info?.bytes ?? null, sha256: info?.sha256 ?? null }])),
      cleanGateRelationship: audit.cleanGateRelationship ?? null,
      deployment: audit.deployment ?? null,
      soakPackage: soakSummary?.package ? { ...soakSummary.package } : null,
      testsDuringBuild: audit.testsDuringBuild ? sanitizeFreeText(audit.testsDuringBuild, { max: 300 }) : null,
    },
    scope: {
      evidenceLevels: ['unit'],
      productionTouched: false,
      realListening: false,
      syntheticAudio: false,
      realMicrophone: false,
      realSpeaker: false,
      realBluetooth: false,
      realNetwork: false,
      humanTest: false,
      productionRoomTouched: false,
      faultInjection: [],
      notes: 'Read-only native package hash/verification audit. No native binary, installer, audio device, network, deployment or installation is executed by the adapter.',
    },
    criteria: {
      rawEvidence: {
        audit: { file: auditLabel, version: audit.version ?? null, zipSha256: audit.zip?.sha256 ?? null, soundCoreSha256: binaries.SoundCore?.sha256 ?? null, files: audit.files ?? null },
        verify: { file: verifyLabel, ok: verify.ok === true, errors: verify.errors?.length ?? null, checks: verify.checks?.length ?? null, zipSha256: verify.zip?.sha256 ?? null },
        soakSummary: soakSummary ? { file: soakLabel, version: soakSummary.package?.version ?? null, soundCoreSha256: soakSummary.package?.soundCoreSha256 ?? null } : null,
      },
      expectedHashes: { zipSha256: expectZipSha256, soundCoreSha256: expectSoundCoreSha256 },
      mapping: 'each assertion is a raw field/hash-chain check from final-package-audit.json + final-package-verify.json: verify status, zip bytes/sha equality, release-copy equality, clean build/commit/source-tree, per-binary hashes in directory+zip sha256sums, clean-gate source/SoundCore identity, soak package binding (when soak summary is supplied), version equality, non-deployment, and optional explicitly supplied expected hashes. No audit check was rerun.',
      note: 'Derived from native final-package-audit.json + final-package-verify.json (+ native-soak-30m-summary.json for package binding). ZIP built from clean HEAD and audited; no deploy/install/installer execution is claimed. Real devices, WinForms UI, system-sound capture and listening remain unverified.',
    },
    startedAt: started,
    unverified: nativeUnverifiedFromAudit(audit),
    assertions: [],
    rounds: [],
    artifacts: [],
    package: nativePackageFromAudit(audit, { auditFile, verifyFile, soakSummary }),
    gateRequired: true,
  });

  const check = (id, name, pass, detail, evidenceFile = auditLabel) => recordAssertion(result, {
    id, category: 'native-package-audit', name, status: pass ? 'pass' : 'fail', severity: 'blocker', required: true,
    detail: sanitizeFreeText(detail, { max: 1200 }), roundId: null, evidence: [evidenceFile],
  });

  const verifyErrors = Array.isArray(verify.errors) ? verify.errors : null;
  check('NATIVE-PKG-VERIFY-OK', 'final-package-verify.json reports ok with no errors', verify.ok === true && verifyErrors !== null && verifyErrors.length === 0, `verify.ok=${JSON.stringify(verify.ok)} errors=${JSON.stringify(verifyErrors)}`, verifyLabel);
  const auditVerifyErrors = Array.isArray(audit.verifyPackage?.errors) ? audit.verifyPackage.errors : null;
  check('NATIVE-PKG-AUDIT-VERIFY-OK', 'Audit verifyPackage reports ok with no errors', audit.verifyPackage?.ok === true && auditVerifyErrors !== null && auditVerifyErrors.length === 0, `audit.verifyPackage.ok=${JSON.stringify(audit.verifyPackage?.ok)} errors=${JSON.stringify(auditVerifyErrors)}`);
  check('NATIVE-PKG-VERIFY-ZIP', 'Verified ZIP bytes and sha256 match the audit ZIP', verify.zip?.sha256 === audit.zip?.sha256 && verify.zip?.bytes === audit.zip?.bytes, `verify.zip=${verify.zip?.bytes} bytes/${JSON.stringify(verify.zip?.sha256)} audit.zip=${audit.zip?.bytes} bytes/${JSON.stringify(audit.zip?.sha256)}`, verifyLabel);
  check('NATIVE-PKG-RELEASE-COPY', 'Audit release-copy sha256 equals the audited ZIP sha256', audit.zip?.releaseCopySha256 === audit.zip?.sha256, `releaseCopySha256=${JSON.stringify(audit.zip?.releaseCopySha256)} zip.sha256=${JSON.stringify(audit.zip?.sha256)}`);
  check('NATIVE-PKG-VERSION-MATCH', 'Audit, verify ZIP, verify directory and in-package BUILD-INFO versions agree', audit.version === verify.zip?.version && audit.version === verify.directory?.version && audit.version === buildInfo.version, `audit=${JSON.stringify(audit.version)} verify.zip=${JSON.stringify(verify.zip?.version)} verify.directory=${JSON.stringify(verify.directory?.version)} build_info=${JSON.stringify(buildInfo.version)}`, verifyLabel);
  check('NATIVE-PKG-CLEAN-BUILD', 'Audit build tree was not tracked-dirty and in-package BUILD-INFO agrees', audit.build?.nativeAppTrackedDirty === false && buildInfo.source?.git?.native_app_tracked_dirty === false, `audit.build.nativeAppTrackedDirty=${JSON.stringify(audit.build?.nativeAppTrackedDirty)} build_info.source.git.native_app_tracked_dirty=${JSON.stringify(buildInfo.source?.git?.native_app_tracked_dirty)}`);
  check('NATIVE-PKG-BUILD-COMMIT', 'Audit build commit equals gitHeadAtCommit and in-package BUILD-INFO commit', typeof audit.build?.sourceCommit === 'string' && audit.build.sourceCommit.length === 40 && audit.gitHeadAtCommit === audit.build.sourceCommit && buildInfo.source?.git?.commit === audit.build.sourceCommit, `build.sourceCommit=${JSON.stringify(audit.build?.sourceCommit)} gitHeadAtCommit=${JSON.stringify(audit.gitHeadAtCommit)} build_info.source.git.commit=${JSON.stringify(buildInfo.source?.git?.commit)}`);
  check('NATIVE-PKG-SOURCE-TREE', 'Audit source-tree sha256 equals in-package BUILD-INFO source tree sha256', typeof audit.build?.sourceTreeSha256 === 'string' && audit.build.sourceTreeSha256.length === 64 && buildInfo.source?.tree_sha256 === audit.build.sourceTreeSha256, `audit.build.sourceTreeSha256=${JSON.stringify(audit.build?.sourceTreeSha256)} build_info.source.tree_sha256=${JSON.stringify(buildInfo.source?.tree_sha256)}`);
  const binaryChains = Object.entries(binaryFileMap).map(([name, fileName]) => {
    const auditSha = binaries[name]?.sha256 ?? null;
    const zipSha = zipSums[fileName] ?? null;
    const dirSha = dirSums[fileName] ?? null;
    return { name, fileName, auditSha, zipSha, dirSha, ok: Boolean(auditSha) && auditSha === zipSha && auditSha === dirSha };
  });
  check('NATIVE-PKG-BINARY-HASH-CHAIN', 'SoundCore/SoundIsle/LoopbackCapture hashes agree across audit binaries, ZIP sha256sums and directory sha256sums', binaryChains.every(b => b.ok), binaryChains.map(b => `${b.name}: audit=${String(b.auditSha).slice(0, 12)} zip=${String(b.zipSha).slice(0, 12)} dir=${String(b.dirSha).slice(0, 12)}`).join('; '), verifyLabel);
  check('NATIVE-PKG-CLEAN-GATE-SOURCE-TREE', 'cleanGateRelationship.sameSourceTree is true', audit.cleanGateRelationship?.sameSourceTree === true, `cleanGateRelationship.sameSourceTree=${JSON.stringify(audit.cleanGateRelationship?.sameSourceTree)} cleanGatePackage=${JSON.stringify(audit.cleanGateRelationship?.cleanGatePackage ?? null)}`);
  check('NATIVE-PKG-CLEAN-GATE-SOUNDCORE', 'cleanGateRelationship SoundCore hash is identical to the audited SoundCore binary', audit.cleanGateRelationship?.soundCoreIdentical === true && Boolean(binaries.SoundCore?.sha256) && audit.cleanGateRelationship?.cleanGateSoundCoreSha256 === binaries.SoundCore.sha256, `soundCoreIdentical=${JSON.stringify(audit.cleanGateRelationship?.soundCoreIdentical)} cleanGateSoundCore=${JSON.stringify(audit.cleanGateRelationship?.cleanGateSoundCoreSha256)} binaries.SoundCore=${JSON.stringify(binaries.SoundCore?.sha256)}`);
  check('NATIVE-PKG-NO-DEPLOY', 'Audit deployment.performed is false (delivery copy only)', audit.deployment?.performed === false, `deployment.performed=${JSON.stringify(audit.deployment?.performed)} note=${sanitizeFreeText(audit.deployment?.note ?? '', { max: 200 })}`);
  if (soakSummary) {
    const sp = soakSummary.package || {};
    const ok = sp.version === audit.version && Boolean(sp.soundCoreSha256) && sp.soundCoreSha256 === binaries.SoundCore?.sha256
      && typeof sp.serverSha256 === 'string' && sp.serverSha256.length === 64
      && typeof sp.testBinarySha256 === 'string' && sp.testBinarySha256.length === 64;
    check('NATIVE-PKG-SOAK-PACKAGE', 'Soak run package version and SoundCore hash match the audited package; server/soak binary hashes present', ok, `soak.version=${JSON.stringify(sp.version)} soak.soundCore=${JSON.stringify(sp.soundCoreSha256)} audit.SoundCore=${JSON.stringify(binaries.SoundCore?.sha256)} soak.server=${JSON.stringify(sp.serverSha256)} soak.testBinary=${JSON.stringify(sp.testBinarySha256)}`, soakLabel);
  }
  if (expectZipSha256) {
    check('NATIVE-PKG-EXPECTED-ZIP', 'Audited ZIP sha256 matches the explicitly expected release-candidate hash', audit.zip?.sha256 === expectZipSha256, `expected=${JSON.stringify(expectZipSha256)} actual=${JSON.stringify(audit.zip?.sha256)}`);
  }
  if (expectSoundCoreSha256) {
    check('NATIVE-PKG-EXPECTED-SOUNDCORE', 'Audited SoundCore sha256 matches the explicitly expected release-candidate hash', binaries.SoundCore?.sha256 === expectSoundCoreSha256, `expected=${JSON.stringify(expectSoundCoreSha256)} actual=${JSON.stringify(binaries.SoundCore?.sha256)}`);
  }
  if (effectiveGit.dirty && effectiveGit.dirty.length) {
    recordAssertion(result, {
      id: 'NATIVE-PKG-GIT-DIRTY', category: 'native-package-audit-integrity',
      name: 'Native package audit git snapshot is clean', status: 'fail', severity: 'blocker', required: true,
      detail: `effective git.dirty=${JSON.stringify(effectiveGit.dirty)}; package audit must be bound to a clean source tree`,
      roundId: null, evidence: [auditLabel],
    });
  }

  const artifactEntries = [];
  if (auditFile) artifactEntries.push([auditFile, { kind: 'native-package-audit', description: 'Raw native final package audit: ZIP/SoundCore hashes, build/source provenance, verifyPackage, cleanGateRelationship, deployment.' }]);
  if (verifyFile) artifactEntries.push([verifyFile, { kind: 'native-package-verify', description: 'Raw native package verification: directory + ZIP hashes, per-file sha256sums, BUILD-INFO, ok/errors.' }]);
  if (soakSummaryFile && existsSync(soakSummaryFile)) artifactEntries.push([soakSummaryFile, { kind: 'native-soak-summary', description: 'Native 30m soak summary; package server/soak binary hashes and SoundCore hash binding.' }]);
  result.artifacts = artifactEntries.map(([file, meta]) => makeArtifact(file, meta, { requireExists: false })).filter(Boolean);
  return finalizeResult(result, {
    finishedAt: finished,
    durationMs: 0,
    cleanup: { applicable: false, note: 'Read-only native package hash/verification audit; no binary, installer, service or device was executed by the adapter.' },
  });
}

export function runPackageAuditAdapter(args = {}) {
  const evidenceDir = cliValue(args, 'nativeEvidence') ? resolveFrom(REPO_ROOT, cliValue(args, 'nativeEvidence')) : DEFAULT_NATIVE_EVIDENCE;
  const webAuditFile = resolveFrom(REPO_ROOT, cliValue(args, 'webAudit') || 'tests/browser/results/phase5/web-package-audit.json');
  const auditFile = resolveFrom(REPO_ROOT, cliValue(args, 'nativeAudit') || path.join(evidenceDir, 'final-package-audit.json'));
  const verifyFile = resolveFrom(REPO_ROOT, cliValue(args, 'nativeVerify') || path.join(evidenceDir, 'final-package-verify.json'));
  const soakSummaryFile = resolveFrom(REPO_ROOT, cliValue(args, 'soakSummary') || path.join(evidenceDir, 'native-soak-30m-summary.json'));
  if (!existsSync(webAuditFile)) throw new Error(`web package audit evidence missing: ${path.basename(webAuditFile)}`);
  if (!existsSync(auditFile)) throw new Error(`native final package audit missing: ${path.basename(auditFile)}`);
  if (!existsSync(verifyFile)) throw new Error(`native final package verify missing: ${path.basename(verifyFile)}`);
  const webAudit = readJsonFile(webAuditFile);
  const nativeAudit = readJsonFile(auditFile);
  const nativeVerify = readJsonFile(verifyFile);
  const soakSummary = existsSync(soakSummaryFile) ? readJsonFile(soakSummaryFile) : null;

  const webGitExplicit = ['webHead', 'webBranch', 'webDirty'].some(k => args[k] !== undefined);
  const webGit = webGitExplicit ? {
    branch: cliValue(args, 'webBranch') || webAudit.git?.branch || 'unknown',
    head: cliValue(args, 'webHead') || webAudit.git?.head || 'unknown',
    dirty: cliValue(args, 'webDirty') !== undefined ? String(cliValue(args, 'webDirty')).split(',').map(s => s.trim()).filter(Boolean) : (webAudit.git?.dirty || []),
  } : null;
  const webResult = buildWebPackageAuditResult({ audit: webAudit, auditFile: webAuditFile, git: webGit });
  const webWritten = finishAdapter(webResult, WEB_PACKAGE_ENVELOPE, args, ADAPTER);

  const nativeGitExplicit = ['nativeHead', 'nativeBranch', 'nativeDirty'].some(k => args[k] !== undefined);
  const nativeGit = nativeGitExplicit ? {
    branch: cliValue(args, 'nativeBranch') || 'unknown',
    head: cliValue(args, 'nativeHead') || nativeAudit.build?.sourceCommit || 'unknown',
    dirty: cliValue(args, 'nativeDirty') !== undefined ? String(cliValue(args, 'nativeDirty')).split(',').map(s => s.trim()).filter(Boolean) : (nativeAudit.build?.nativeAppTrackedDirty === true ? ['native-app (tracked dirty per audit)'] : []),
  } : null;
  const nativeResult = buildNativePackageAuditResult({
    audit: nativeAudit, verify: nativeVerify, auditFile, verifyFile,
    soakSummary, soakSummaryFile: existsSync(soakSummaryFile) ? soakSummaryFile : null,
    git: nativeGit,
    expectZipSha256: cliValue(args, 'expectZipSha256') || null,
    expectSoundCoreSha256: cliValue(args, 'expectSoundCoreSha256') || null,
  });
  const nativeWritten = finishAdapter(nativeResult, NATIVE_PACKAGE_ENVELOPE, args, ADAPTER);
  process.exitCode = [webResult, nativeResult].reduce((worst, r) => {
    const code = exitCodeForStatus(r.status);
    return Math.max(worst, code === 2 || code === 3 ? code : (r.status === 'pass' ? 0 : 1));
  }, 0);
  return { web: { result: webResult, written: webWritten }, native: { result: nativeResult, written: nativeWritten } };
}

if (isMain(import.meta.url)) runAdapterMain(ADAPTER, args => runPackageAuditAdapter(args));
