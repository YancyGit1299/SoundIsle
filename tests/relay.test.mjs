// Pure/loopback Node tests for the Phase 3 test-only UDP relay + signaling
// candidate rewrite. No SFU, no Chrome, no fixed ports: the relay socket test
// uses ephemeral loopback UDP sockets owned by the test and closes them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { wavBuffer, WAV_SAMPLE_RATE } from '../scripts/e2e/lib/fake-audio.mjs';
import {
  DelayQueue, ImpairmentDecider, RelayPool, XorShift32,
  classifyDatagram, normalizeProfileName, resolveImpairmentParams, directionDelayApplied,
  diffSnapshotCounters, directionDelta, hashSeed, scrubAddressLiterals, IMPAIRMENT_PROFILES,
} from '../scripts/e2e/lib/udp-relay.mjs';
import {
  WsFrameParser, encodeWsFrame, encodeJsonFrame,
  rewriteCandidateString, rewriteSdpCandidates, rewriteIceCandidateObject, countSdpCandidates,
} from '../scripts/e2e/lib/signal-proxy.mjs';

const chromeCandidate = 'candidate:158475192 1 udp 2122260223 192.0.2.10 60694 typ host generation 0 ufrag AbCd network-id 1 network-cost 10';
const sfuCandidate = 'candidate:3618010761 1 udp 2130706431 198.51.100.7 17838 typ host generation 0 ufrag XyZw';
const tcpCandidate = 'candidate:9 1 tcp 1518280447 192.0.2.10 9 typ host tcptype active';

test('relay classifier: STUN/DTLS/RTCP bypass, RTP is the only impaired kind', () => {
  const stun = Buffer.alloc(20); stun[0] = 0x00; stun[1] = 0x01; stun.writeUInt32BE(0x2112a442, 4);
  assert.equal(classifyDatagram(stun), 'stun');
  const stunOk = Buffer.alloc(20); stunOk[0] = 0x01; stunOk[1] = 0x01; stunOk.writeUInt32BE(0x2112a442, 4);
  assert.equal(classifyDatagram(stunOk), 'stun');
  const dtls = Buffer.from([0x16, 0xfe, 0xfd, 0x00, 0x01, 0x00]); // handshake
  assert.equal(classifyDatagram(dtls), 'dtls');
  const rtp = Buffer.from([0x80, 0x6f, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0xde, 0xad, 0xbe, 0xef, 1, 2, 3, 4]); // PT 111 Opus
  assert.equal(classifyDatagram(rtp), 'rtp');
  const rtcp = Buffer.from([0x80, 0xc9, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0xde, 0xad, 0xbe, 0xef]); // PT 201 RR
  assert.equal(classifyDatagram(rtcp), 'rtcp');
  assert.equal(classifyDatagram(Buffer.from([0x47])), 'other');
});

test('impairment profiles/params normalize and reject invalid values', () => {
  assert.equal(normalizeProfileName('delay+jitter+reorder'), 'delay-jitter-reorder');
  assert.equal(normalizeProfileName('loss'), 'loss');
  assert.equal(normalizeProfileName('combined'), 'combined');
  assert.equal(directionDelayApplied(IMPAIRMENT_PROFILES.loss), false);
  assert.equal(directionDelayApplied(IMPAIRMENT_PROFILES['delay-jitter-reorder']), true);
  const d = resolveImpairmentParams({ profile: 'delay+jitter+reorder', baseDelayMs: 80, jitterMaxMs: 40 });
  assert.equal(d.profile, 'delay-jitter-reorder');
  assert.equal(d.params.baseDelayMs, 80);
  assert.equal(d.params.jitterMaxMs, 40);
  assert.equal(d.params.lossPct, 0);
  assert.throws(() => resolveImpairmentParams({ profile: 'loss', lossPct: 150 }), /invalid impairment parameter/);
  assert.throws(() => normalizeProfileName('bogus'), /unknown impairment profile/);
});

test('fixed-seed loss/delay decisions are reproducible and match configured bounds', () => {
  const params = resolveImpairmentParams({ profile: 'loss', lossPct: 2.5 }).params;
  const a = new ImpairmentDecider({ params, seed: 1234 });
  const b = new ImpairmentDecider({ params, seed: 1234 });
  let drops = 0;
  const n = 20000;
  for (let i = 0; i < n; i++) {
    const x = a.decide(), y = b.decide();
    assert.deepEqual(x, y, 'same seed/sequence => same decision');
    if (x.drop) drops++;
  }
  // 2.5% of 20000 = 500; allow a small deterministic margin (actual stream is deterministic).
  assert.ok(drops > 400 && drops < 600, `drop count ${drops} should be near 2.5%`);
  assert.equal(new XorShift32(7).next(), new XorShift32(7).next());
  const dp = resolveImpairmentParams({ profile: 'delay+jitter+reorder', baseDelayMs: 100, jitterMaxMs: 60, reorderPct: 5, reorderHoldMs: 40 }).params;
  const c = new ImpairmentDecider({ params: dp, seed: 99 });
  let reorders = 0, maxExtra = 0;
  for (let i = 0; i < 5000; i++) {
    const d = c.decide();
    assert.equal(d.drop, false);
    if (d.reorder) reorders++;
    maxExtra = Math.max(maxExtra, d.extraDelayMs);
    assert.ok(d.extraDelayMs <= dp.jitterMaxMs + dp.reorderHoldMs);
  }
  assert.ok(reorders > 150 && reorders < 350, `reorderSelected ${reorders} near 5%`);
  assert.ok(maxExtra > 60, 'jitter+hold range exercised');
});

test('DelayQueue releases by time, is bounded, and counts reordering per RTP SSRC', () => {
  const q = new DelayQueue({ maxEntries: 4 });
  // Packet seq 0 delayed 80ms, seq 1 delayed 20ms -> seq 1 releases first.
  assert.equal(q.push({ seq: 0, releaseAt: 1000, ssrc: 7, payload: Buffer.from([0]) }), true);
  assert.equal(q.push({ seq: 1, releaseAt: 940, ssrc: 7, payload: Buffer.from([1]) }), true);
  assert.equal(q.push({ seq: 2, releaseAt: 960, ssrc: 7, payload: Buffer.from([2]) }), true);
  assert.equal(q.push({ seq: 3, releaseAt: 980, ssrc: 7, payload: Buffer.from([3]) }), true);
  assert.equal(q.push({ seq: 4, releaseAt: 990, ssrc: 7, payload: Buffer.from([4]) }), false, 'bounded queue rejects overflow');
  assert.equal(q.dropOverflow, 1);
  assert.equal(q.nextReleaseAt(), 940);
  assert.deepEqual(q.drainReady(950).map(x => [x.entry.seq, x.reordered]), [[1, false]]);
  // At 1000: seq 2,3,0 release in releaseAt order; seq 2 is < maxReleased(1)? no -> not reordered; seq 0 is < 2 -> reordered.
  assert.deepEqual(q.drainReady(1000).map(x => [x.entry.seq, x.reordered]), [[2, false], [3, false], [0, true]]);
  assert.equal(q.size, 0);
  assert.equal(q.released, 4);
  // Different SSRCs do not count as reordering against each other.
  const q2 = new DelayQueue();
  q2.push({ seq: 10, releaseAt: 100, ssrc: 1 }); q2.push({ seq: 20, releaseAt: 50, ssrc: 2 });
  assert.deepEqual(q2.drainReady(200).map(x => [x.entry.seq, x.reordered]), [[20, false], [10, false]]);
});

test('candidate rewrite changes only UDP address/port; ICE credentials/fingerprint/other lines untouched', () => {
  const target = { address: '127.0.0.1', port: 41234 };
  const r = rewriteCandidateString(chromeCandidate, target);
  assert.equal(r.rewritten, true);
  assert.equal(r.original.address, '192.0.2.10');
  assert.equal(r.original.port, 60694);
  assert.equal(r.candidate, 'candidate:158475192 1 udp 2122260223 127.0.0.1 41234 typ host generation 0 ufrag AbCd network-id 1 network-cost 10');
  assert.equal(rewriteCandidateString(tcpCandidate, target).rewritten, false, 'TCP candidate must not be rewritten');
  assert.equal(rewriteCandidateString(sfuCandidate, target).candidate.includes('127.0.0.1 41234'), true);
  // Idempotent: already-rewritten candidate is not counted again.
  const again = rewriteCandidateString(r.candidate, target);
  assert.equal(again.rewritten, false);
  assert.equal(again.candidate, r.candidate);

  const sdp = [
    'v=0', 'o=- 123 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111',
    'c=IN IP4 0.0.0.0', 'a=rtcp:9 IN IP4 0.0.0.0', 'a=ice-ufrag:AbCd', 'a=ice-pwd:secretpwdvalue',
    'a=fingerprint:sha-256 AA:BB:CC', `a=${chromeCandidate}`, `a=${tcpCandidate}`,
    'a=mid:0', 'a=rtpmap:111 opus/48000/2', '',
  ].join('\r\n');
  const before = countSdpCandidates(sdp);
  assert.deepEqual(before, { total: 2, udp: 1 });
  const rr = rewriteSdpCandidates(sdp, target);
  assert.equal(rr.rewritten, 1);
  assert.equal(rr.originals.length, 1);
  assert.ok(rr.sdp.includes('a=candidate:158475192 1 udp 2122260223 127.0.0.1 41234 typ host'));
  assert.ok(rr.sdp.includes(`a=${tcpCandidate}`), 'TCP line preserved byte-for-byte');
  for (const keep of ['a=ice-ufrag:AbCd', 'a=ice-pwd:secretpwdvalue', 'a=fingerprint:sha-256 AA:BB:CC', 'a=rtcp:9 IN IP4 0.0.0.0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=mid:0']) {
    assert.ok(rr.sdp.includes(keep), `kept ${keep}`);
  }
  // ICE candidate object: rewrite nested candidate string, keep mid/index/ufrag.
  const ice = { candidate: chromeCandidate, sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'AbCd' };
  const ir = rewriteIceCandidateObject(ice, target);
  assert.equal(ir.rewritten, true);
  assert.equal(ir.candidate.sdpMid, '0');
  assert.equal(ir.candidate.sdpMLineIndex, 0);
  assert.equal(ir.candidate.usernameFragment, 'AbCd');
  assert.ok(ir.candidate.candidate.includes('127.0.0.1 41234'));
  assert.equal(ir.original.port, 60694);
});

test('WebSocket frame parser handles masking, 16/64-bit lengths, chunking and control frames', () => {
  const payloads = [Buffer.from('hello'), Buffer.alloc(200, 0x61), Buffer.alloc(70000, 0x62), Buffer.alloc(0)];
  for (const mask of [false, true]) {
    for (const p of payloads) {
      const frame = encodeWsFrame(p, { opcode: 0x1, mask });
      const parser = new WsFrameParser();
      // Feed one byte at a time to exercise chunk boundaries.
      let got = [];
      for (let i = 0; i < frame.length; i++) got = got.concat(parser.push(frame.subarray(i, i + 1)));
      assert.equal(got.length, 1);
      assert.equal(got[0].opcode, 0x1);
      assert.equal(got[0].fin, true);
      assert.equal(got[0].masked, mask);
      if (p.length !== 70000) assert.ok(got[0].payload.equals(p));
      if (p.length === 70000) assert.equal(got[0].payload.length, 70000);
      assert.ok(got[0].raw.length >= p.length);
    }
  }
  // Masked client frame decodes to the original JSON even though the wire bytes are scrambled.
  const json = encodeJsonFrame({ t: 'offer', sdp: { type: 'offer', sdp: 'x'.repeat(300) } }, { mask: true });
  assert.equal(json[1] & 0x80, 0x80, 'client->server frame is masked');
  const parser = new WsFrameParser();
  const parsed = parser.push(json);
  assert.equal(parsed.length, 1);
  assert.equal(JSON.parse(parsed[0].payload.toString('utf8')).t, 'offer');
  // Control frame (ping) + data frame in one chunk: both surfaced, ping raw preserved.
  const ping = encodeWsFrame(Buffer.from('pp'), { opcode: 0x9, mask: false });
  const data = encodeJsonFrame({ t: 'hello' }, { mask: false });
  const got = new WsFrameParser().push(Buffer.concat([ping, data]));
  assert.deepEqual(got.map(f => f.opcode), [0x9, 0x1]);
  assert.ok(got[0].raw.equals(ping));
  // Multiple frames in one chunk with a split header.
  const a = encodeWsFrame(Buffer.from('aaa'), { opcode: 0x1 }); const b = encodeWsFrame(Buffer.from('bbb'), { opcode: 0x1 });
  const p2 = new WsFrameParser();
  assert.equal(p2.push(Buffer.concat([a, b.subarray(0, 3)])).length, 1);
  const rest = p2.push(b.subarray(3));
  assert.equal(rest.length, 1);
  assert.equal(rest[0].payload.toString(), 'bbb');
});

test('speech-gap stimulus is deterministic, audible in speech and near-silent in gaps', () => {
  const opts = { freq: 220, amp: 0.3, seed: 1, seconds: 2, speechGaps: { speechMs: 1000, silenceMs: 500, offsetMs: 0, gapNoiseAmp: 0.0012 } };
  const a = wavBuffer(opts), b = wavBuffer(opts), c = wavBuffer({ ...opts, speechGaps: { ...opts.speechGaps, offsetMs: 250 } });
  assert.ok(a.equals(b), 'same seed/params => identical speech-gap WAV');
  assert.ok(!a.equals(c), 'talker offsets produce distinct WAVs');
  const rms = (fromMs, toMs) => {
    let sum = 0, n = 0;
    for (let i = Math.round(fromMs * WAV_SAMPLE_RATE / 1000); i < Math.round(toMs * WAV_SAMPLE_RATE / 1000); i++) {
      const v = a.readInt16LE(44 + i * 2) / 32768; sum += v * v; n++;
    }
    return Math.sqrt(sum / n);
  };
  const speech = rms(300, 800);
  const gap = rms(1100, 1400);
  assert.ok(speech > 0.08, `speech RMS ${speech} should be audible`);
  assert.ok(gap < 0.003, `gap RMS ${gap} should be near-silent`);
  // Default (no speechGaps) stays the Phase 2 continuous harmonic.
  const cont = wavBuffer({ freq: 220, amp: 0.3, seed: 1, seconds: 1 });
  assert.equal(cont.length, 44 + WAV_SAMPLE_RATE * 2);
});

test('RelayPool binds ephemeral loopback relays, applies targets, and releases ports on close', async () => {
  const pool = new RelayPool({ clients: [{ id: 'T1', name: 'QA-T1' }, { id: 'Q3', name: 'QA-Q3' }], sfuPort: 65534, seed: 20270101 });
  await pool.start();
  try {
    assert.equal(pool.linkList().length, 4, '2 clients x up/down relays');
    const ports = pool.linkList().map(l => l.port);
    assert.equal(new Set(ports).size, 4, 'distinct relay ports');
    for (const l of pool.linkList()) {
      assert.ok(l.port > 0 && l.port < 65536);
      assert.ok(['up', 'down'].includes(l.side));
    }
    assert.equal(pool.isActive(), false);
    const cfg = pool.setImpairment({ target: 'QA-Q3', direction: 'downlink', profile: 'loss', seed: 42, lossPct: 2.5 });
    assert.equal(cfg.active, true);
    assert.equal(cfg.profile, 'loss');
    assert.equal(cfg.targets.length, 1);
    assert.equal(cfg.targets[0].linkId, 'Q3:down');
    assert.equal(cfg.targets[0].direction, 'downlink');
    assert.ok(cfg.ruleSeeds[0].ruleSeed > 0);
    assert.equal(pool.isActive(), true);
    assert.equal(pool.link('Q3', 'down').rules.downlink.profile, 'loss');
    assert.equal(pool.link('T1', 'up').rules.downlink, undefined, 'non-target link not impaired');
    // Only the target link/direction has an active rule.
    const active = pool.linkList().flatMap(l => Object.keys(l.rules).map(d => `${l.id}:${d}`));
    assert.deepEqual(active, ['Q3:down:downlink']);
    // Snapshot/diff helpers are consistent (no packets sent here).
    const snap = pool.counters();
    const delta = diffSnapshotCounters(snap, snap);
    assert.equal(delta.aggregate.downlink.dropped, 0);
    assert.equal(directionDelta(delta, 'Q3:down', 'downlink').forwarded, 0);
    assert.equal(snap.candidateRewrite, null);
    assert.throws(() => pool.setImpairment({ target: 'nobody', direction: 'downlink', profile: 'loss' }), /unknown impairment target client/);
    // clearImpairment removes active rules and reports previous config.
    const cleared = pool.clearImpairment();
    assert.equal(cleared.cleared, true);
    assert.equal(cleared.profile, 'loss');
    assert.equal(pool.isActive(), false);
    assert.equal(pool.linkList().flatMap(l => Object.keys(l.rules)).length, 0);
    const closeReport = await pool.close();
    assert.equal(closeReport.closed, true);
    assert.equal(closeReport.linksClosed, 4);
    assert.equal(closeReport.portsFree, true, 'every relay UDP port re-bindable after close');
    assert.equal(closeReport.portsChecked, 4);
  } finally {
    if (!pool.closed) await pool.close();
  }
});

test('relay helpers scrub address literals and hash seeds deterministically', () => {
  assert.equal(scrubAddressLiterals('send ECONNREFUSED 127.0.0.1:17838'), 'send ECONNREFUSED <redacted-ip>:17838');
  assert.equal(hashSeed(1, 'Q3:down', 'downlink'), hashSeed(1, 'Q3:down', 'downlink'));
  assert.notEqual(hashSeed(1, 'Q3:down', 'downlink'), hashSeed(2, 'Q3:down', 'downlink'));
});
