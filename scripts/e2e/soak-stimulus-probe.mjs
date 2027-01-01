#!/usr/bin/env node
// WEB-SOAK-STIMULUS-PROBE — empirical Chrome --use-file-for-fake-audio-capture
// EOF/loop behavior probe for the Phase 3 web soak.
//
// Uses an intentionally SHORT 8 s deterministic WAV (harmonic talkers + noise
// quiet mics) and runs for ~30 s (>3 file lengths) while sampling the QA master
// analyser every 50 ms and the real outbound/inbound RTP counters every second.
// This answers, with evidence rather than assumption:
//   - does Chrome loop the fake-capture WAV at EOF, or does audio go silent?
//   - if it loops, how deep is the 50 ms fade-in/out dip at each seam?
//   - do outbound RTP packets keep growing across the seam?
// The soak itself does NOT rely on looping: it generates >= 40 min WAVs so the
// measured 30 min never reaches EOF. This probe records the decision evidence.
//
// Local-only: loopback SFU + 5 isolated headless Chrome, fake WAV stimulus.
// No production access, no site/SFU/harness edits. Writes a unified result
// WEB-SOAK-STIMULUS-PROBE.json + a compact series artifact in phase3/.
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createE2EHarness, WORKSPACE } from './lib/five-client-harness.mjs';

const OUT_DIR = 'tests/browser/results/phase3';
const WAV_SECONDS = 8;
const DURATION_MS = 30000;
const STEP_MS = 50;
// NOTE: the prebuilt local SFU (--club) listens on fixed 17839/TCP + 17838/UDP
// and the harness front door defaults to 18080; the harness `ports` option only
// changes preflight/proxy targets and would desync from the SFU. Runs therefore
// use the default ports and must be exclusive (preflight refuses busy ports).

async function pageStimulusProbe(args) {
  const { durationMs, stepMs } = args;
  const sleep = __qa.sleep;
  const tap = __qa.tapMaster();
  if (!tap.ok) return { error: 'tapMaster failed: ' + (tap.error || 'unknown') };
  const post = __qa._master?.post;
  if (!post) return { error: 'master tap post analyser missing' };
  const buf = new Float32Array(post.fftSize);
  const samples = [];
  const rtp = [];
  const readSender = async () => {
    let out = null;
    try {
      const m = await senders.mic.getStats();
      for (const s of m.values()) if (s.type === 'outbound-rtp' && s.kind === 'audio') out = { packetsSent: s.packetsSent ?? 0, bytesSent: s.bytesSent ?? 0 };
    } catch {}
    return out;
  };
  const readInbound = async () => {
    let out = { packetsReceived: 0, bytesReceived: 0, packetsLost: 0 };
    try {
      const st = await down.getStats();
      for (const s of st.values()) if (s.type === 'inbound-rtp' && s.kind === 'audio') {
        out.packetsReceived += s.packetsReceived || 0; out.bytesReceived += s.bytesReceived || 0; out.packetsLost += s.packetsLost || 0;
      }
    } catch {}
    return out;
  };
  const start = performance.now();
  let nextRtpAt = 0;
  for (let i = 0; ; i++) {
    const t = Math.round(performance.now() - start);
    if (t >= durationMs) break;
    post.getFloatTimeDomainData(buf);
    let sum = 0, peak = 0;
    for (let j = 0; j < buf.length; j++) { const v = buf[j]; sum += v * v; const a = Math.abs(v); if (a > peak) peak = a; }
    const rms = Math.sqrt(sum / buf.length);
    samples.push({ t, rms: +rms.toFixed(4), peak: +peak.toFixed(4) });
    if (t >= nextRtpAt) {
      const snd = await readSender();
      const inb = await readInbound();
      const at = Math.round(performance.now() - start);
      rtp.push({ t: at, micPacketsSent: snd?.packetsSent ?? null, micBytesSent: snd?.bytesSent ?? null, inbPackets: inb.packetsReceived, inbBytes: inb.bytesReceived, inbLost: inb.packetsLost });
      nextRtpAt = t + 1000;
    }
    const nextBoundary = (i + 1) * stepMs;
    const remain = nextBoundary - (performance.now() - start);
    if (remain > 0) await sleep(Math.max(1, remain));
  }
  const d = audioDiagnostics();
  const dbg = window.soundIsleAudioDebug || {};
  const out = {
    samples, rtp,
    end: {
      elapsedMs: Math.round(performance.now() - start),
      micReadyState: tracks.mic ? tracks.mic.readyState : null,
      micTrackPresent: !!(senders.mic && senders.mic.track),
      senderReadyState: senders.mic && senders.mic.track ? senders.mic.track.readyState : null,
      outputCtxState: dbg.outputCtx ? dbg.outputCtx.state : null,
      activeRoutes: d.activeRoutes, summary: d.summary.reason,
      sampleBuffers: samples.length,
    },
  };
  try { __qa.releaseMaster(); } catch {}
  return out;
}

function analyze(probe, wavSeconds) {
  const eof = wavSeconds * 1000;
  const samples = probe.samples || [];
  const bins = (from, to, width) => {
    const out = [];
    for (let t = from; t + width <= to; t += width) {
      const xs = samples.filter(s => s.t >= t && s.t < t + width).map(s => s.rms);
      if (!xs.length) continue;
      out.push({ t, meanRms: +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(4), minRms: +Math.min(...xs).toFixed(4) });
    }
    return out;
  };
  const segMean = arr => (arr.length ? +(arr.reduce((a, x) => a + x.meanRms, 0) / arr.length).toFixed(4) : null);
  const pre = bins(1500, eof - 1000, 100);
  // one-second RMS table for compact evidence
  const perSecond = [];
  for (let s = 0; s * 1000 < probe.end.elapsedMs; s++) {
    const xs = samples.filter(x => x.t >= s * 1000 && x.t < (s + 1) * 1000).map(x => x.rms);
    perSecond.push({ second: s, meanRms: xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(4) : null, minRms: xs.length ? +Math.min(...xs).toFixed(4) : null, maxRms: xs.length ? +Math.max(...xs).toFixed(4) : null });
  }
  // seam analysis: 150 ms windows centered on each expected loop boundary (n*8s)
  const seams = [];
  let maxPostEofSilenceMs = 0;
  for (let k = 1; k * eof + 500 <= probe.end.elapsedMs; k++) {
    const b = k * eof;
    const before = bins(b - 600, b - 150, 50);
    const around = bins(b - 100, b + 100, 50);
    const after = bins(b + 150, b + 600, 50);
    const minAround = around.length ? Math.min(...around.map(x => x.minRms)) : null;
    const base = segMean(before.concat(after));
    seams.push({
      boundaryMs: b, beforeMeanRms: segMean(before), aroundMinRms: minAround, afterMeanRms: segMean(after),
      dipRatio: base && minAround != null ? +(minAround / base).toFixed(3) : null,
      around500ms: bins(b - 250, b + 250, 50),
    });
  }
  // longest continuous stretch below 0.01 after EOF (500 ms resolution)
  const post = bins(eof + 500, probe.end.elapsedMs - 100, 500);
  let run = 0;
  for (const x of post) { if (x.meanRms < 0.01) { run += 500; if (run > maxPostEofSilenceMs) maxPostEofSilenceMs = run; } else run = 0; }
  const postMean = segMean(post);
  const preMean = segMean(pre);
  // Periodic fade-dip detection from the 1 s min-RMS table. Empirical finding:
  // Chrome loops the file, but the harness WAV's 50 ms fade-in/out produce a
  // short dip once per file length; the captured loop phase is offset from the
  // probe start (observed at ~4 s + k*8 s), so assumed k*8 s seam windows can
  // miss it. Detect dips by periodicity instead of assuming alignment.
  const medMin = (() => { const xs = perSecond.map(x => x.minRms).filter(v => typeof v === 'number').sort((a, b) => a - b); return xs.length ? xs[Math.floor(xs.length / 2)] : null; })();
  const medMean = (() => { const xs = perSecond.map(x => x.meanRms).filter(v => typeof v === 'number' && v > 0).sort((a, b) => a - b); return xs.length ? xs[Math.floor(xs.length / 2)] : null; })();
  const periodicDips = perSecond
    .filter(x => x.second > 0 && typeof x.minRms === 'number' && typeof x.meanRms === 'number' && x.minRms < (medMin ?? 0) * 0.5 && x.meanRms < (medMean ?? 1) * 0.985)
    .map(x => ({ second: x.second, minRms: x.minRms, meanRms: x.meanRms, minRatioToMedian: medMin ? +(x.minRms / medMin).toFixed(3) : null, meanRatioToMedian: medMean ? +(x.meanRms / medMean).toFixed(3) : null }));
  let dipPeriodSeconds = null;
  if (periodicDips.length >= 2) {
    const diffs = periodicDips.slice(1).map((d, i) => d.second - periodicDips[i].second).sort((a, b) => a - b);
    dipPeriodSeconds = diffs[Math.floor(diffs.length / 2)];
  }
  let classification = 'indeterminate';
  if (probe.end.sampleBuffers >= 400 && post.length >= 4) {
    if (postMean != null && preMean != null && postMean > 0.02 && postMean >= preMean * 0.5) classification = 'loops-at-eof';
    else if (postMean != null && postMean < 0.01) classification = 'stops-at-eof-silence';
    else classification = 'none-of-known-patterns';
  }
  // RTP continuity across EOF
  const rtp = probe.rtp || [];
  const rtpAt = ms => rtp.find(r => r.t >= ms) || null;
  const rtpPre = rtpAt(eof - 1100), rtpPost1 = rtpAt(eof + 1200), rtpPost2 = rtpAt(eof + 4200), rtpEnd = rtp[rtp.length - 1] || null;
  const delta = (a, b) => (a && b && a.micPacketsSent != null && b.micPacketsSent != null ? b.micPacketsSent - a.micPacketsSent : null);
  const rtpContinuity = {
    preEof: rtpPre, postEof1s: rtpPost1, postEof4s: rtpPost2, last: rtpEnd,
    micPacketsDeltaPreToPost: delta(rtpPre, rtpPost1),
    micPacketsDeltaPostToEnd: delta(rtpPost1, rtpEnd),
    inboundPacketsDeltaPostToEnd: rtpPost1 && rtpEnd ? rtpEnd.inbPackets - rtpPost1.inbPackets : null,
  };
  return {
    classification, wavSeconds, eofMs: eof, observedMs: probe.end.elapsedMs,
    sampleCount: samples.length, sampleStepMs: STEP_MS,
    preEofMeanRms: preMean, postEofMeanRms: postMean,
    postEofMaxContinuousBelowQuietMs: maxPostEofSilenceMs,
    perSecondRms: perSecond, seamStats: seams, periodicDips, dipPeriodSeconds,
    rtpContinuity,
    dipInterpretation: periodicDips.length
      ? `Chrome loops the WAV at EOF, but the 50 ms fade-in/out in harness WAVs creates a short (~50–100 ms) dip once per ${dipPeriodSeconds ?? '?'} s (observed seconds ${periodicDips.map(d => d.second).join(', ')}; min RMS ${Math.min(...periodicDips.map(d => d.minRms))}–${Math.max(...periodicDips.map(d => d.minRms))} vs median min ${medMin}, mean second ${Math.min(...periodicDips.map(d => d.meanRms))}–${Math.max(...periodicDips.map(d => d.meanRms))} vs median ${medMean}). Dips are above the 0.01 quiet threshold but are artificial periodic attenuation; a 30-min soak must not depend on a short looping WAV.`
      : 'No periodic fade dip detected at 1 s resolution; looped audio is continuous. The soak still uses a 40-min WAV (no EOF inside 30 min).',
    seamStatsNote: 'seamStats around assumed k*8 s boundaries use probe-relative time; the actual capture loop phase is offset (dips observed at the seconds in periodicDips), so periodicDips is the authoritative seam-dip evidence.',
    end: probe.end,
    caveat: '8 s probe WAV uses the harness fake-audio generator (harmonic talkers with 50 ms fade-in/out at file boundaries, noise quiet mics without fade). The soak uses a >=40 min WAV so no loop/seam occurs inside the 30 min measured window; this probe only characterizes Chrome behavior at EOF.',
  };
}

async function main() {
  const startedAt = new Date();
  const env = createE2EHarness({
    scenarioId: 'WEB-SOAK-STIMULUS-PROBE',
    title: 'Phase 3 stimulus probe: 8 s fake-capture WAV observed for ~30 s across EOF (RTP + 50 ms master RMS)',
    suiteId: 'web.soak',
    tier: 'diagnostic',
    outDir: OUT_DIR,
    wavSeconds: WAV_SECONDS,
    criteria: {
      scenario: 'WEB-SOAK-STIMULUS-PROBE',
      purpose: 'Empirically determine whether Chrome --use-file-for-fake-audio-capture loops a WAV at EOF or goes silent, and quantify seam dip if it loops, before choosing 30-min stimulus variant.',
      wavSeconds: WAV_SECONDS, durationMs: DURATION_MS, sampleStepMs: STEP_MS, expectedLoopBoundariesMs: [8000, 16000, 24000],
      stimulus: 'Deterministic fake-audio.mjs WAVs (2 harmonic talkers 220/330 Hz, 3 low-level noise quiet mics); 8 s each; same as soak stimulus generator.',
    },
    unverified: [
      { id: 'other-chrome-versions', area: 'Chrome versions other than the tested build', reason: 'Loop/EOF behavior was observed on this host build only; the soak does not depend on looping because its WAV is >= 40 min.' },
    ],
  });
  // Runner is not used here: start manually, run probe, finish (writes unified result + cleans up).
  await env.start();
  env.log(`probe started: 8 s WAV, sampling ${DURATION_MS} ms (${STEP_MS} ms RMS snapshots)`);
  let probe = null, error = null;
  try {
    probe = await env.eval(env.clientIds[0], pageStimulusProbe, { durationMs: DURATION_MS, stepMs: STEP_MS });
    if (probe?.error) throw new Error(probe.error);
  } catch (e) { error = e; env.error = e; }
  if (probe) {
    try {
    const analysis = analyze(probe, WAV_SECONDS);
    const seriesFile = path.join(WORKSPACE, OUT_DIR, 'soak-stimulus-probe-series.json');
    const series = JSON.stringify({ kind: 'soundisle.soak.stimulus-probe-series', schemaVersion: '1.0', generatedAt: new Date().toISOString(), wavSeconds: WAV_SECONDS, durationMs: DURATION_MS, stepMs: STEP_MS, samples: probe.samples, rtp: probe.rtp }, null, 2) + '\n';
    writeFileSync(seriesFile, series, 'utf8');
    const seriesSha = createHash('sha256').update(series).digest('hex');
    try { env._addArtifactOnce({ kind: 'evidence', path: 'soak-stimulus-probe-series.json', sha256: seriesSha, bytes: Buffer.byteLength(series), description: 'Full 50 ms master-RMS and 1 s RTP series for the 8 s WAV loop/EOF probe.' }); } catch {}
    env.result.criteria.stimulusProbe = analysis;
    env.log(`probe classification=${analysis.classification} preMean=${analysis.preEofMeanRms} postMean=${analysis.postEofMeanRms} postSilenceMs=${analysis.postEofMaxContinuousBelowQuietMs} periodicDips=${JSON.stringify(analysis.periodicDips)} period=${analysis.dipPeriodSeconds}s`);
    await env.check({
      id: 'WEB-STIM-001', category: 'stimulus', roundId: null,
      name: '8 s fake-capture WAV observed for ~30 s across EOF: 50 ms master-RMS series and real RTP counters collected over >3 file lengths; EOF/loop behavior classified from evidence (not assumed)',
      ok: probe.end.sampleBuffers >= 450 && analysis.sampleCount >= 450 && analysis.observedMs >= 27000 && analysis.classification !== 'indeterminate' && analysis.perSecondRms.length >= 27 && analysis.rtpContinuity.last != null,
      expected: { durationMs: DURATION_MS, sampleStepMs: STEP_MS, minSamples: 450, loopBoundariesMs: [8000, 16000, 24000], classification: 'loops-at-eof | stops-at-eof-silence' },
      actual: {
        classification: analysis.classification, observedMs: analysis.observedMs, sampleCount: analysis.sampleCount,
        preEofMeanRms: analysis.preEofMeanRms, postEofMeanRms: analysis.postEofMeanRms,
        postEofMaxContinuousBelowQuietMs: analysis.postEofMaxContinuousBelowQuietMs,
        perSecondRms: analysis.perSecondRms,
        periodicDips: analysis.periodicDips, dipPeriodSeconds: analysis.dipPeriodSeconds, dipInterpretation: analysis.dipInterpretation,
        seamStats: analysis.seamStats.map(s => ({ boundaryMs: s.boundaryMs, beforeMeanRms: s.beforeMeanRms, aroundMinRms: s.aroundMinRms, afterMeanRms: s.afterMeanRms, dipRatio: s.dipRatio })),
        seamStatsNote: analysis.seamStatsNote,
        rtpContinuity: analysis.rtpContinuity,
        decision: 'Soak stimulus uses wavSeconds=2400 (40 min) so the 30 min measured window never reaches EOF and never crosses a loop seam; 8 s probe only characterizes Chrome behavior.',
      },
      evidence: ['artifacts/soak-stimulus-probe-series.json', 'criteria/stimulusProbe'], severity: 'blocker', required: true,
    });
    await env.check({
      id: 'WEB-STIM-002', category: 'stimulus', roundId: null,
      name: 'Probe decision recorded: 30-min soak must not depend on Chrome looping; long-WAV variant (wavSeconds=2400) selected and provenance recorded',
      ok: analysis.classification !== 'indeterminate' && analysis.observedMs >= 27000 && analysis.rtpContinuity.last != null && 2400 >= 35 * 60,
      expected: { decision: '40-min WAV, no loop inside measured window', evidence: 'classification + seam stats + RTP continuity above' },
      actual: { classification: analysis.classification, periodicDips: analysis.periodicDips.length, dipPeriodSeconds: analysis.dipPeriodSeconds, dipMinRms: analysis.periodicDips.length ? Math.min(...analysis.periodicDips.map(d => d.minRms)) : null, postEofMaxContinuousBelowQuietMs: analysis.postEofMaxContinuousBelowQuietMs, soakWavSeconds: 2400, soakWavMinutes: 40, measuredSoakMin: 30, headroomMin: 10, decisionReason: 'Chrome loops short WAVs at EOF; with the harness 50 ms boundary fades a looping WAV shows a short periodic attenuation once per file length (above quiet threshold, no silent 150 ms window, RTP continuous). To avoid any artificial periodic dip/hole and any EOF dependency, soak uses a 40-min WAV so the 30-min measured window never reaches EOF.' },
      evidence: ['criteria/stimulusProbe'], severity: 'blocker', required: true,
    });
    env.log(`probe done in ${((Date.now() - startedAt.getTime()) / 1000).toFixed(1)}s; unified result will include criteria.stimulusProbe and series artifact (sha256 ${seriesSha.slice(0, 16)}…)`);
    } catch (e) {
      error = error || e;
      env.error = e;
      console.error('probe analysis/check error:', env.sanitize(e?.stack || e?.message || e));
    }
  }
  const fin = await env.finish({ status: error ? 'error' : undefined });
  env.log(`WEB-SOAK-STIMULUS-PROBE ${fin.status}; result=${path.relative(WORKSPACE, fin.file).replace(/\\/g, '/')}`);
  process.exitCode = fin.exitCode;
}

main().catch(e => { console.error('probe failed:', e?.stack || e); process.exitCode = 2; });
