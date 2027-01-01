// WEB-E2E-06 - one member shares a screen and voice continues (2 repeats).
//
// Five-client real local-SFU room (QA-T1/T2 talkers + QA-Q3/Q4/Q5 quiet open
// mics, all remote members 200%). Two full share cycles with different
// sharer/viewer pairs:
//   Share 1: QA-T1 shares through the real #screen path with a TEST display
//            capture stand-in (getDisplayMedia -> canvas.captureStream(15) video
//            + synthetic oscillator audio track); local SFU forwards screen and
//            sound; QA-Q3 clicks the real "watch" button in #streams so the SFU
//            forwards and the app attaches the screen video + shared-sound route.
//   Share 2: QA-T2 shares (same stand-in, new synthetic capture); QA-Q4 watches.
// Per share: shared-sound volume/mute matrix through the real watched-share UI
// (range 100->50, shared-sound mute button on/off, back to 100) proving the
// shared-sound route has its own gain/mute independent from member voice; real
// #screen "stop share" click; verify shared tracks/routes/nodes released, no
// lingering share state, and voice keeps flowing on all clients.
// R01 baseline + R03/R05 post-stop rounds + R02/R04 active-share rounds all do
// 20x150ms master RMS, graph/route counters, real SFU RTP, transitions, real
// exports on all 5 clients. R01 runs checkBaselineRound; fault/action rounds
// are verified with explicit profiles; final leave/GC/release round runs
// checkReleaseRound.
//
// Unverified: real screen/system-audio capture, real display content and real
// human watching/listening. The capture here is a labelled synthetic stand-in.
import { pfSnapshot, pfMeasureRoutes, pfReleaseQa, pfRememberPeerMic, pfComparePeerMic } from './lib/page-fns.mjs';
import {
  pfInstallFakeDisplay, pfUninstallFakeDisplay, pfPrepareShareUi, pfStartFakeShare, pfWatchShare, pfStopShare,
  pfShareSoundMatrix, pfVideoStats,
} from './lib/action-fns.mjs';
import { ev, chk, measureRound, leaveAll, gcAudit, sleep, hostGate, ALL, NAME } from './lib/envx.mjs';
import { verifyRound } from './lib/round-verify.mjs';
import { checkBaselineRound, checkReleaseRound, DEFAULT_THRESHOLDS, THRESHOLD_PROVENANCE } from '../lib/round-checks.mjs';
import { assessGcAudit } from '../lib/five-client-harness.mjs';

const T1 = NAME.T1, T2 = NAME.T2, Q3 = NAME.Q3, Q4 = NAME.Q4, Q5 = NAME.Q5;
const SHARER1 = T1, VIEWER1 = Q3, SHARER2 = T2, VIEWER2 = Q4;
const NON_SHARERS = [Q3, Q4, Q5];

const snap = (env, name) => ev(env, name, pfSnapshot);
const routes = (env, name, items) => ev(env, name, pfMeasureRoutes, items);
const routeBy = (snapshot, peerName, kind = 'mic') => (snapshot?.routes || []).find(r => r.peerName === peerName && r.kind === kind) || null;
const peerBy = (snapshot, name) => (snapshot?.peers || []).find(p => p.name === name) || null;
const close = (a, b, tol = 0.15) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
const obj = (round, name) => round.clients.find(c => c.name === name) || null;

export default {
  id: 'WEB-E2E-06',
  title: 'Five-client local-SFU share matrix 06: one member shares a screen via real #screen path with synthetic display-capture stand-in (canvas video + oscillator sound), remote member watches via real UI watch button and attaches the shared-sound route; 4 mic routes/voice continuity, independent shared-sound gain/mute, real #screen stop releases shared tracks/routes, no lingering share state, repeated 2 times (QA-T1->QA-Q3, QA-T2->QA-Q4); per-round export/GC/final release',
  tier: 'commit',
  faultInjection: ['fake-getDisplayMedia', 'synthetic-display-audio-track'],
  criteria: {
    plannedRoundIds: ['R01', 'R02', 'R03', 'R04', 'R05', 'R90'],
    rounds: ['R01', 'R02', 'R03', 'R04', 'R05', 'R90'],
    shareCycles: [
      { cycle: 1, sharer: SHARER1, viewer: VIEWER1, activeRound: 'R02', stopRound: 'R03' },
      { cycle: 2, sharer: SHARER2, viewer: VIEWER2, activeRound: 'R04', stopRound: 'R05' },
    ],
    displayStandIn: 'fake getDisplayMedia returns canvas.captureStream(15) video (640x360 synthetic pattern) + oscillator->MediaStreamDestination audio track (550Hz amp 0.10); launched through the real #screen button -> toggle(screen) -> tuneCapture -> replace -> sender.replaceTrack. Real screen/system audio capture is NOT verified.',
    watchPath: 'viewer clicks the real "watch" button in #streams -> watch(id) -> SFU forwards screen video + sound track -> app attaches screen video and creates a separate sound route (kind=sound, forceMuted=false) with its own GainNode (default 100%).',
    soundMatrix: 'real #shares input.shareVolume 100->50 and real shared-sound mute button on/off, back to 100; checks shared sound gain/mute independent from member voice routes',
    videoCodec: 'the screen transceiver is pre-negotiated at room join (server hello.h264=true; default codec preference h264). The scenario does NOT pretend to switch codec after join; it records the negotiated sender codec and requires real encoded frames on the sharer and decoded frames on the viewer (codec-agnostic).',
    sharedSoundSignal: 'shared-sound routes have no speech-highlight AnalyserNode in the app (the speaking halo is voice-only), so routeSignals for kind=sound carry null RMS; shared-sound level/gain/mute is measured with real track taps through the watched-share UI, and the route gain/reason is verified in the exported bundle',
    masterSignal: { windows: 20, windowMs: 150, quietThreshold: 0.01, viewerMaxMultiplier: 1.35, voiceStillAudible: '>0.02, silentWindows=0' },
    thresholds: { ...DEFAULT_THRESHOLDS },
    thresholdProvenance: { ...THRESHOLD_PROVENANCE },
    syntheticFixture: 'QA-* names are synthetic test peers; fake WAV stimulus + synthetic canvas/oscillator display stand-in only; no real microphone/speaker/screen/system sound',
  },
  unverified: [
    { id: 'real-screen-capture', area: 'real full-screen/window/game capture and real system audio loopback', reason: 'Share video/audio come from a synthetic canvas.captureStream() + oscillator stand-in; real screen/system audio capture is not verified.' },
    { id: 'real-share-watching', area: 'real multi-person watching, real display/codec/GPU behavior and real listening', reason: 'headless Chrome + synthetic display track + local SFU; real 5-person watching/listening and real hardware/GPU encoding are not verified.' },
  ],
  async run(env) {
    await hostGate(env, { label: 'WEB-E2E-06' });
    await env.start();
    env.log('WEB-E2E-06 start: baseline round R01');
    const rounds = {};

    // ================================================================ R01 baseline (no share)
    rounds.R01 = await measureRound(env, { roundId: 'R01', phase: 'baseline', extra: { note: 'no share: all 5 present, 4 mic routes each, all remote members 200%' } });
    await checkBaselineRound(env, rounds.R01, { present: env.clientIds, left: [] });
    await env.throwIfFailed();
    const baseSignal = Object.fromEntries(rounds.R01.clients.map(c => [c.name, c.signal?.meanRms]));
    const bounds = Object.fromEntries(Object.entries(baseSignal).map(([n, v]) => [n, { meanRmsMin: +(v * 0.85).toFixed(4), meanRmsMax: +(v * 1.15).toFixed(4) }]));
    const viewerBounds = (name) => ({ meanRmsMin: +(baseSignal[name] * 0.85).toFixed(4), meanRmsMax: +(baseSignal[name] * 1.35).toFixed(4) });
    const beforeShare = { t1: await snap(env, T1), t2: await snap(env, T2), q3: await snap(env, Q3) };
    await chk(env, {
      id: 'WEB-SHARE-0601', category: 'share', name: 'No-share phase before any screen share: no screen/sound live tracks or share routes on any client, no #streams/#shares share UI, liveTracks.screen/sound=false, dormant senders recorded; all 5 clients have 4 ok mic routes at 200%',
      ok: beforeShare.t1.liveTracks.screen === false && beforeShare.t1.liveTracks.sound === false && beforeShare.t1.dormantSendTransceivers.screen === true && beforeShare.t1.dormantSendTransceivers.sound === true
        && beforeShare.t1.diag.activeRoutes === 4 && beforeShare.t1.dom.streamButtons === 0 && beforeShare.t1.dom.sharesHidden === true
        && beforeShare.t2.liveTracks.screen === false && beforeShare.t2.liveTracks.sound === false && beforeShare.q3.liveTracks.screen === false && beforeShare.q3.liveTracks.sound === false
        && beforeShare.q3.diag.activeRoutes === 4 && beforeShare.q3.routes.every(r => r.kind === 'mic' && r.reason === 'ok' && r.targetGain === 2)
        && rounds.R01.clients.every(c => c.signal?.meanRms > 0.02 && c.signal?.silentWindows === 0 && c.graph?.liveTracks?.screen === false && c.graph?.liveTracks?.sound === false),
      expected: { shareState: 'none', liveTracks: { mic: true, screen: false, sound: false }, dormant: { mic: false, screen: true, sound: true }, routes: '4 mic each', streamsButtons: 0, sharesHidden: true },
      actual: {
        t1: { liveTracks: beforeShare.t1.liveTracks, dormant: beforeShare.t1.dormantSendTransceivers, activeRoutes: beforeShare.t1.diag.activeRoutes, streamButtons: beforeShare.t1.dom.streamButtons, sharesHidden: beforeShare.t1.dom.sharesHidden },
        t2: { liveTracks: beforeShare.t2.liveTracks, activeRoutes: beforeShare.t2.diag.activeRoutes },
        q3: { liveTracks: beforeShare.q3.liveTracks, activeRoutes: beforeShare.q3.diag.activeRoutes, routeKinds: beforeShare.q3.routes.map(r => r.kind), streamButtons: beforeShare.q3.dom.streamButtons, sharesHidden: beforeShare.q3.dom.sharesHidden },
      },
      roundId: 'R01',
    });

    // ================================================================ Share cycle 1: QA-T1 shares, QA-Q3 watches
    await ev(env, SHARER1, pfInstallFakeDisplay);
    const shareUi1 = await ev(env, SHARER1, pfPrepareShareUi);
    const start1 = await ev(env, SHARER1, pfStartFakeShare);
    await env.waitForAll(() => {
      const p = [...peers.values()].find(x => x.name === 'QA-T1');
      const btn = [...document.querySelectorAll('#streams button')].find(b => (b.textContent || '').includes('QA-T1'));
      return !!p && p.screen === true && p.sound === true && !!btn;
    }, { clients: [T2, Q3, Q4, Q5], label: 'remote clients see QA-T1 screen+sound state and real watch button', timeoutMs: 15000 });
    const watch1 = await ev(env, VIEWER1, pfWatchShare, { sharerName: SHARER1 });
    await env.waitFor(SHARER1, () => {
      const d = audioDiagnostics();
      return !!tracks.screen && !!tracks.sound && tracks.screen.waiting === false && senders.screen?.track?.id === tracks.screen.id && senders.sound?.track?.id === tracks.sound.id
        && d.output.state === 'running' && d.routes.length === 4;
    }, { label: 'QA-T1 share publication woken by viewer: senders attached, output running', timeoutMs: 15000 });
    await env.waitFor(VIEWER1, () => {
      const p = [...peers.values()].find(x => x.name === 'QA-T1');
      return !!p && !!p.tracks?.screen && p.tracks.screen.readyState === 'live' && p.share?.video && p.share.video.videoWidth > 0
        && !!p.tracks?.sound && p.tracks.sound.readyState === 'live' && p.audioRoutes?.sound?.element && !p.audioRoutes.sound.element.paused
        && !!document.querySelector('#shares input.shareVolume');
    }, { label: 'QA-Q3 watching: screen video decoding + shared sound route playing + share sound UI', timeoutMs: 15000 });
    await env.sleep(700);
    const videoSharer1 = await ev(env, SHARER1, pfVideoStats);
    const videoViewer1 = await ev(env, VIEWER1, pfVideoStats);
    const snapShare1 = { t1: await snap(env, T1), q3: await snap(env, Q3), t2: await snap(env, T2), q4: await snap(env, Q4) };
    const rmsShare1 = await routes(env, VIEWER1, [{ name: T2, kind: 'mic', ms: 420 }, { name: Q4, kind: 'mic', ms: 320 }]);
    await chk(env, {
      id: 'WEB-SHARE-0602', category: 'share', name: 'Share 1 start (QA-T1 real #screen path + synthetic canvas/oscillator stand-in): screen+sound live tracks published via senders (waiting for viewer then woken), remotes see QA-T1 screen/sound + watch button; QA-Q3 real watch click attaches screen video + separate shared-sound route (kind=sound, gain 1) with real decoded video frames; mic routes untouched',
      ok: start1.reached === true && start1.fixture?.synthetic === true && start1.fixture.framesDrawn > 0 && start1.fixture.timerActive === true
        && start1.self.tracksAreFixture === true && start1.self.screenReadyState === 'live' && start1.self.soundReadyState === 'live'
        && start1.self.screenWaiting === true && start1.self.liveTracks.screen === true && start1.self.liveTracks.sound === true && start1.self.liveTracks.mic === true
        && start1.self.screenButtonText === '停止共享' && start1.self.screenTrackSources === 0 && start1.self.soundTrackSources === 0
        && watch1.reached === true && watch1.buttonFound === true && watch1.watchingSharer === true
        && watch1.tracks.screenPresent === true && watch1.tracks.screenReadyState === 'live' && watch1.tracks.soundPresent === true && watch1.tracks.soundReadyState === 'live'
        && watch1.soundRoute?.kind === 'sound' && watch1.soundRoute.level === 1 && watch1.soundRoute.targetGain === 1 && close(watch1.soundRoute.gainNodeValue, 1, 0.08)
        && watch1.soundRoute.reason === 'ok' && watch1.soundRoute.anchorPaused === false && watch1.soundRoute.anchorMuted === true && watch1.soundRoute.trackPresent === true
        && watch1.shareBox?.hasSoundButton === true && watch1.shareBox?.hasSoundRange === true && watch1.shareBox?.videoConnected === true
        && (peerBy(snapShare1.q3, T1)?.share?.videoWidth || 0) > 0 && peerBy(snapShare1.q3, T1)?.share?.videoConnected === true
        && (videoSharer1.up || []).some(v => !v.audio && v.framesEncoded > 0 && v.bytesSent > 0 && v.packetsSent > 0)
        && (videoViewer1.down || []).some(v => v.framesDecoded > 0 && v.bytesReceived > 0)
        && snapShare1.t1.liveTracks && snapShare1.t1.liveTracks.screen === true && snapShare1.t1.liveTracks.sound === true
        && snapShare1.t1.self?.senderTrackMatchesOwn?.screen === true && snapShare1.t1.self?.senderTrackMatchesOwn?.sound === true
        && snapShare1.q3.routes.length === 5 && snapShare1.q3.routes.filter(r => r.kind === 'mic').every(r => r.reason === 'ok' && r.targetGain === 2)
        && routeBy(snapShare1.q3, T1, 'sound')?.targetGain === 1 && routeBy(snapShare1.q3, T1, 'sound')?.reason === 'ok'
        && snapShare1.q3.diag.activeRoutes === 5 && snapShare1.q3.dom.audios === 5 && snapShare1.q3.dom.shareBoxes === 1 && snapShare1.q3.dom.sharesHidden === false
        && snapShare1.q3.audit.appDestinationsCreated === snapShare1.t1.audit.appDestinationsCreated
        && snapShare1.t1.diag.activeRoutes === 4 && snapShare1.t2.diag.activeRoutes === 4 && snapShare1.t2.liveTracks.screen === false
        && snapShare1.t2.dom.streamButtons >= 1 && snapShare1.q4.dom.streamButtons >= 1
        && rmsShare1.find(x => x.name === T2)?.rms > 0.15 && rmsShare1.find(x => x.name === Q4)?.rms < 0.02
        && (rounds.R01.clients.find(c => c.name === T1)?.graph?.counters?.routesCreated === 4),
      expected: {
        shareStart: { realPath: '#screen -> toggle(screen) -> fake getDisplayMedia -> tuneCapture -> replace -> sender.replaceTrack', fixture: 'canvas.captureStream(15) + oscillator amp 0.10 (synthetic stand-in)', tracks: { screen: 'live', sound: 'live' }, waitingForViewerFirst: true, liveTracks: { mic: true, screen: true, sound: true }, appWebAudioSourcesForShare: 0 },
        viewer: { watched: true, screenVideo: 'live + decoded frames', soundRoute: { kind: 'sound', level: 1, targetGain: 1, gain: 1, reason: 'ok', anchorPaused: false }, activeRoutes: 5, audios: 5, shareBoxes: 1, shareSoundUi: true },
        video: { sharerFramesEncoded: '>0', viewerFramesDecoded: '>0', codec: 'negotiated at join (recorded); not assumed to be VP8' },
        voice: { t2RouteRmsMin: 0.15, quietQ4RmsMax: 0.02, allMicGains: 2 },
        others: { t2LiveTracksScreen: false, watchButtonsVisible: true },
      },
      actual: {
        shareUi: shareUi1, start: start1, watch: watch1,
        video: { sharerUp: (videoSharer1.up || []).filter(v => !v.audio), viewerDown: videoViewer1.down || [], viewerUp: videoViewer1.up || [] },
        snapshots: { t1: { liveTracks: snapShare1.t1.liveTracks, dormant: snapShare1.t1.dormantSendTransceivers, senderMatchesOwn: snapShare1.t1.self?.senderTrackMatchesOwn, activeRoutes: snapShare1.t1.diag.activeRoutes, streamButtons: snapShare1.t1.dom.streamButtons }, q3: { activeRoutes: snapShare1.q3.diag.activeRoutes, audios: snapShare1.q3.dom.audios, shareBoxes: snapShare1.q3.dom.shareBoxes, sharesHidden: snapShare1.q3.dom.sharesHidden, routes: snapShare1.q3.routes.map(r => ({ peer: r.peerName, kind: r.kind, level: r.level, targetGain: r.targetGain, gain: r.gainNodeValue, reason: r.reason, anchorPaused: r.anchorPaused })), appDestinationsCreated: snapShare1.q3.audit.appDestinationsCreated }, t2: { liveTracks: snapShare1.t2.liveTracks, activeRoutes: snapShare1.t2.diag.activeRoutes, streamButtons: snapShare1.t2.dom.streamButtons }, q4: { streamButtons: snapShare1.q4.dom.streamButtons } },
        rmsShare1: rmsShare1.map(x => ({ name: x.name, ok: x.ok, rms: x.rms })),
      },
      roundId: 'R02',
    });

    // --- shared-sound gain/mute matrix on QA-Q3 while watching QA-T1 ---
    // Include the other talker (QA-T2) so member-voice independence is proven on
    // the same snapshot as the shared-sound gain/mute changes.
    const matrix1 = await ev(env, VIEWER1, pfShareSoundMatrix, { sharerName: SHARER1, voiceNames: [T2], measureMs: 360 });
    rounds.R02 = await measureRound(env, { roundId: 'R02', phase: 'action-share-active-1', expectedRoutes: { T1: 4, T2: 4, Q3: 5, Q4: 4, Q5: 4 }, extra: { action: 'QA-T1 shares (synthetic display stand-in), QA-Q3 watches; shared sound route active', expectedRoutes: { T1: 4, T2: 4, Q3: 5, Q4: 4, Q5: 4 } } });
    await verifyRound(env, rounds.R02, {
      scenario: '06', tag: 'R02', present: ALL, left: [],
      perClient: {
        [T1]: {
          liveTracks: { mic: true, screen: true, sound: true }, dormant: { mic: false, screen: false, sound: false },
          signal: bounds[T1],
          audio: { outboundTargets: [{ senderKind: 'mic', targetBitrate: 32000 }, { senderKind: 'sound', targetBitrate: 96000, minPackets: 1, requireGrowth: false }] },
        },
        [T2]: { signal: bounds[T2] },
        [Q3]: {
          expectedRoutes: 5,
          soundRoute: { expected: true, level: 1, targetGain: 1, reason: 'ok' },
          signal: viewerBounds(Q3),
          routeSignals: { count: 5, speakingMinRms: 0.02, quietMaxRms: 0.02 },
          continuity: { routesCreated: 1, sourcesCreated: 1, elementsCreated: 1, auditSourcesCreated: 1 },
        },
        [Q4]: { signal: bounds[Q4] }, [Q5]: { signal: bounds[Q5] },
      },
    });
    await env.throwIfFailed();
    const r02q3 = obj(rounds.R02, Q3), r02t1 = obj(rounds.R02, T1);
    const r02q3Inbound = r02q3?.rtp?.inbound || [];
    const r02t1Outbound = r02t1?.rtp?.outbound || [];
    await chk(env, {
      id: 'WEB-SHARE-0603', category: 'gain', name: 'Shared-sound gain/mute matrix through real watched-share UI (QA-Q3 watching QA-T1): range 100->50 lowers only shared sound gain/RMS (0.5x), shared mute button sets sound targetGain=0/reason=share-muted while member voice routes keep gain 2 and full RMS; unmute/restore 100; no route/Source churn; real SFU RTP has separate sound inbound row + 96000 bps outbound sound sender',
      ok: matrix1.error === undefined && matrix1.steps?.length === 5
        && matrix1.steps.map(s => s.step).join(',') === 'before,volume50,muted,unmuted,restored100'
        && (() => { const s = Object.fromEntries(matrix1.steps.map(x => [x.step, x])); const sound = st => st.routes.find(r => r.kind === 'sound'); const micT1 = st => st.routes.find(r => r.name === T1 && r.kind === 'mic'); const micT2 = st => st.routes.find(r => r.name === T2 && r.kind === 'mic'); const rms = (st, kind, name) => st.rms.find(x => x.kind === kind && x.name === name)?.rms; const baseSound = rms(s.before, 'sound', T1), baseT1 = rms(s.before, 'mic', T1), baseT2 = rms(s.before, 'mic', T2);
          return baseSound > 0.04 && baseT1 > 0.2 && baseT2 > 0.15
            && sound(s.before).level === 1 && sound(s.before).targetGain === 1 && close(sound(s.before).gainNodeValue, 1, 0.08) && sound(s.before).reason === 'ok' && s.before.summary === 'ok'
            && sound(s.volume50).level === 0.5 && sound(s.volume50).targetGain === 0.5 && close(sound(s.volume50).gainNodeValue, 0.5, 0.05) && sound(s.volume50).reason === 'ok'
            && rms(s.volume50, 'sound', T1) / baseSound > 0.42 && rms(s.volume50, 'sound', T1) / baseSound < 0.58
            && sound(s.muted).targetGain === 0 && sound(s.muted).gainNodeValue < 0.03 && rms(s.muted, 'sound', T1) < 0.0008
            && sound(s.muted).reason === 'share-muted' && sound(s.muted).shareMuted === true && sound(s.muted).muteReason === 'share-muted' && sound(s.muted).effectiveMuted === true
            && s.muted.summary === 'share-muted' && s.muted.share.soundMuted === true && s.muted.share.buttonText.includes('开启共享声音')
            && micT1(s.muted).reason === 'ok' && micT1(s.muted).targetGain === 2 && close(micT1(s.muted).gainNodeValue, 2, 0.15) && rms(s.muted, 'mic', T1) > 0.2
        && micT2(s.muted).reason === 'ok' && micT2(s.muted).targetGain === 2 && close(micT2(s.muted).gainNodeValue, 2, 0.15) && rms(s.muted, 'mic', T2) > 0.15
            && sound(s.unmuted).targetGain === 0.5 && close(sound(s.unmuted).gainNodeValue, 0.5, 0.05) && sound(s.unmuted).reason === 'ok' && s.unmuted.summary === 'ok'
            && rms(s.unmuted, 'sound', T1) / baseSound > 0.42 && rms(s.unmuted, 'sound', T1) / baseSound < 0.58
            && s.unmuted.share.soundMuted === false && s.unmuted.share.buttonText.includes('关闭共享声音')
            && sound(s.restored100).targetGain === 1 && close(sound(s.restored100).gainNodeValue, 1, 0.08)
            && rms(s.restored100, 'sound', T1) / baseSound > 0.8 && rms(s.restored100, 'sound', T1) / baseSound < 1.2
            && ['before', 'volume50', 'muted', 'unmuted', 'restored100'].every(k => Math.abs(rms(s[k], 'mic', T1) / baseT1 - 1) < 0.25 && Math.abs(rms(s[k], 'mic', T2) / baseT2 - 1) < 0.25 && micT1(s[k]).targetGain === 2 && micT2(s[k]).targetGain === 2)
            && ['before', 'volume50', 'muted', 'unmuted', 'restored100'].every(k => s[k].routesCreated === s.before.routesCreated && s[k].routesReleased === s.before.routesReleased && s[k].sourcesCreated === s.before.sourcesCreated && s[k].sourcesReleased === s.before.sourcesReleased); })()
        && r02q3Inbound.length === 5 && r02q3Inbound.filter(r => r.trackKind === 'sound').length === 1 && r02q3Inbound.filter(r => r.trackKind === 'mic').length === 4
        && r02q3Inbound.every(r => r.packetsLost === 0 && r.packetsReceived > 0)
        && r02t1Outbound.some(o => o.senderKind === 'sound' && o.targetBitrate === 96000 && o.packetsSent > 0 && o.bytesSent > 0)
        && r02t1Outbound.some(o => o.senderKind === 'mic' && o.targetBitrate === 32000 && o.packetsSent > 0)
        && r02q3?.signal?.meanRms >= viewerBounds(Q3).meanRmsMin && r02q3?.signal?.meanRms <= viewerBounds(Q3).meanRmsMax && r02q3?.signal?.silentWindows === 0 && r02q3?.signal?.peak < 1.0,
      expected: {
        steps: ['before', 'volume50', 'muted', 'unmuted', 'restored100'],
        shareVolume50: { soundGain: 0.5, soundRmsRatio: '0.42-0.58', voiceGain: 2, voiceRms: 'within 25% of before' },
        shareMuted: { soundTargetGain: 0, soundRmsMax: 0.0008, soundReason: 'share-muted', button: '开启共享声音', voiceT1: { gain: 2, rmsMin: 0.2, reason: 'ok' }, voiceT2: { gain: 2, rmsMin: 0.15 } },
        sharedUnmutedRestored: { gain: 0.5, restoredTo: 1, rms: 'back to baseline 0.8-1.2x' },
        noRouteOrSourceChurn: true,
        rtp: { viewerInboundRows: 5, soundRows: 1, micRows: 4, packetsLost: 0, sharerSoundOutboundBitrate: 96000, sharerMicOutboundBitrate: 32000 },
        viewerMaster: 'within 0.85-1.35x baseline, silentWindows=0, peak<1.0',
      },
      actual: {
        matrix: { steps: (matrix1.steps || []).map(s => ({ step: s.step, rangeValue: s.rangeValue, summary: s.summary, share: s.share, routes: s.routes, rms: s.rms })), errors: matrix1.errors },
        rtp: { q3Inbound: r02q3Inbound.map(r => ({ kind: r.trackKind, packets: r.packetsReceived, lost: r.packetsLost, bytes: r.bytesReceived, deltaPackets: r.windowDelta?.packetsReceived ?? null })), t1Outbound: r02t1Outbound.map(o => ({ sender: o.senderKind, packetsSent: o.packetsSent, bytesSent: o.bytesSent, targetBitrate: o.targetBitrate, deltaPackets: o.windowDelta?.packetsSent ?? null })) },
        r02Signal: rounds.R02.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak })),
      },
      roundId: 'R02',
    });

    // --- stop share 1 through the real #screen button ---
    const stop1 = await ev(env, SHARER1, pfStopShare, { sharerName: SHARER1 });
    await env.waitForAll(() => {
      const p = [...peers.values()].find(x => x.name === 'QA-T1');
      const p2 = [...peers.values()].find(x => x.name === 'QA-T2');
      const d = audioDiagnostics();
      // QA-T1 itself has no peer entry for QA-T1; others see p.screen=false, no share tracks/routes. All clients: own screen/sound tracks gone, senders empty.
      return (!p || (p.screen === false && !p.tracks?.screen && !p.tracks?.sound && !p.audioRoutes?.sound)) && (!p2 || p2.screen === false)
        && !tracks.screen && !tracks.sound && (!senders.screen || !senders.screen.track) && (!senders.sound || !senders.sound.track)
        && document.querySelectorAll('#streams button').length === 0 && document.getElementById('shares').hidden === true
        && d.output.state === 'running' && d.routes.length === 4 && d.routes.every(r => r.kind === 'mic' && r.reason === 'ok');
    }, { clients: ALL, label: 'share 1 stopped: no share tracks/routes/buttons, 4 ok mic routes, output running', timeoutMs: 15000 });
    await env.sleep(500);
    const afterStop1 = { t1: await snap(env, T1), q3: await snap(env, Q3), t2: await snap(env, T2), q4: await snap(env, Q4) };
    const rmsAfterStop1 = await routes(env, Q3, [{ name: T1, kind: 'mic', ms: 420 }, { name: T2, kind: 'mic', ms: 420 }, { name: Q4, kind: 'mic', ms: 320 }]);

    rounds.R03 = await measureRound(env, { roundId: 'R03', phase: 'action-share-stopped-1', extra: { action: 'QA-T1 real #screen stop share after viewer QA-Q3 watched', expectedRoutes: 4 } });
    await verifyRound(env, rounds.R03, {
      scenario: '06', tag: 'R03', present: ALL, left: [],
      perClient: {
        [T1]: { signal: bounds[T1], audio: { outboundTargets: [{ senderKind: 'mic', targetBitrate: 32000 }], allowedKinds: ['sound'] } },
        [T2]: { signal: bounds[T2] },
        [Q3]: { signal: bounds[Q3], continuity: { routesReleased: 1, sourcesReleased: 1, elementsReleased: 1, auditSourcesDisconnected: 1 } },
        [Q4]: { signal: bounds[Q4] }, [Q5]: { signal: bounds[Q5] },
      },
    });
    await env.throwIfFailed();
    const r03q3 = obj(rounds.R03, Q3), r03t1 = obj(rounds.R03, T1);
    const r03T1SoundOut = (r03t1?.rtp?.outbound || []).find(o => o.senderKind === 'sound') || null;
    await chk(env, {
      id: 'WEB-SHARE-0604', category: 'share', name: 'Share 1 real #screen stop: shared screen/sound tracks ended and senders cleared, liveTracks screen/sound=false, dormant screen/sound=true, button back to share screen; viewer releases shared-sound route (activeRoutes 5->4, +1 released) and share UI; no remaining share tracks/routes/nodes on any client; 4 mic routes + voice RMS continue on all 5',
      ok: stop1.reached === true && stop1.before.liveTracks.screen === true && stop1.before.liveTracks.sound === true && stop1.before.tracksAreFixture === true
        && stop1.before.senderScreenHasTrack === true && stop1.before.senderSoundHasTrack === true
        && stop1.after.liveTracks.mic === true && stop1.after.liveTracks.screen === false && stop1.after.liveTracks.sound === false
        && stop1.after.screenText === '共享屏幕' && stop1.after.senderScreenHasTrack === false && stop1.after.senderSoundHasTrack === false
        && stop1.after.dormantSendTransceivers.mic === false && stop1.after.dormantSendTransceivers.screen === true && stop1.after.dormantSendTransceivers.sound === true
        && stop1.after.fixture?.videoTrackReadyState === 'ended' && stop1.after.fixture?.audioTrackReadyState === 'ended'
        && stop1.after.activeRoutes === 4 && stop1.after.routeKinds.every(k => k === 'mic') && stop1.after.summary === 'ok' && stop1.after.shareStatsHidden === true
        && afterStop1.t1.diag.activeRoutes === 4 && afterStop1.t1.dom.audios === 4 && afterStop1.t1.liveTracks.screen === false && afterStop1.t1.liveTracks.sound === false
        && afterStop1.t1.dom.streamButtons === 0 && afterStop1.t1.dom.sharesHidden === true
        && afterStop1.q3.diag.activeRoutes === 4 && afterStop1.q3.dom.audios === 4 && afterStop1.q3.diag.counters.routesReleased === 1 && afterStop1.q3.diag.counters.sourcesReleased === 1
        && afterStop1.q3.dom.shareBoxes === 0 && afterStop1.q3.dom.sharesHidden === true && afterStop1.q3.dom.streamButtons === 0
        && afterStop1.q3.diag.recentRoutes.some(r => r.kind === 'sound' && r.peerName === T1)
        && afterStop1.q3.trackSourceMap[`${T1}:sound`] === undefined
        && afterStop1.q3.diag.activeRoutes === 4 && afterStop1.q3.dom.audios === 4
        && afterStop1.t2.dom.streamButtons === 0 && afterStop1.q4.dom.streamButtons === 0 && afterStop1.q4.diag.activeRoutes === 4
        && afterStop1.t2.liveTracks.screen === false && afterStop1.q4.diag.activeRoutes === 4
        && rmsAfterStop1.find(x => x.name === T1)?.rms > 0.2 && rmsAfterStop1.find(x => x.name === T2)?.rms > 0.15 && rmsAfterStop1.find(x => x.name === Q4)?.rms < 0.02
        && rounds.R03.clients.every(c => c.signal?.meanRms > 0.02 && c.signal?.silentWindows === 0 && c.signal?.peak < 1.0)
        && rounds.R03.clients.every(c => c.graph?.liveTracks?.screen === false && c.graph?.liveTracks?.sound === false && c.graph?.activeRoutes === 4 && (c.rtp?.inbound || []).every(r => r.trackKind === 'mic'))
        // Sender-stopped proof: two post-stop samples of senders.sound outbound-rtp
        // 500ms apart (Chrome keeps the row with frozen packetsSent; a round measured
        // immediately after the stop may still include the last pre-stop packets in
        // its windowDelta, so the strict zero-delta check is done on these samples
        // and on the next steady round - see r04T1SoundOut in WEB-SHARE-0606).
        && stop1.soundOutbound?.stopped === true
        && r03q3 && r03q3.rtp.inbound.length === 4 && r03t1 && (r03t1.signal?.meanRms >= baseSignal[T1] * 0.85) && (r03t1.signal?.meanRms <= baseSignal[T1] * 1.15),
      expected: {
        sharerAfterStop: { liveTracks: { mic: true, screen: false, sound: false }, dormant: { mic: false, screen: true, sound: true }, sendersHaveTracks: false, fixtureTracks: 'ended', button: '共享屏幕', activeRoutes: 4 },
        viewerAfterStop: { activeRoutes: 4, audios: 4, shareBoxes: 0, sharesHidden: true, routesReleasedDelta: 1, sourcesReleasedDelta: 1, recentSoundRouteReleased: true, noShareTrackSource: true },
        others: { streamButtons: 0, activeRoutes: 4 },
        audio: { t1RmsMin: 0.2, t2RmsMin: 0.15, quietQ4RmsMax: 0.02, allClientsMaster: '>0.02, silentWindows=0, peak<1.0' },
        rtp: { allInboundRowsMic: true, t1SoundOutbound: 'two post-stop samples 500ms apart show packetsSent frozen/absent (sender stopped); the stop round may still show the last pre-stop packets in its windowDelta; R04 confirms strict delta 0; mic continues' },
      },
      actual: {
        stop: stop1, after: { t1: { activeRoutes: afterStop1.t1.diag.activeRoutes, audios: afterStop1.t1.dom.audios, liveTracks: afterStop1.t1.liveTracks, streamButtons: afterStop1.t1.dom.streamButtons, sharesHidden: afterStop1.t1.dom.sharesHidden }, q3: { activeRoutes: afterStop1.q3.diag.activeRoutes, audios: afterStop1.q3.dom.audios, shareBoxes: afterStop1.q3.dom.shareBoxes, sharesHidden: afterStop1.q3.dom.sharesHidden, streamButtons: afterStop1.q3.dom.streamButtons, routesReleased: afterStop1.q3.diag.counters.routesReleased, sourcesReleased: afterStop1.q3.diag.counters.sourcesReleased, recentRoutes: afterStop1.q3.diag.recentRoutes.map(r => ({ peer: r.peerName, kind: r.kind, endReason: r.endReason, reason: r.reason })) }, t2: { streamButtons: afterStop1.t2.dom.streamButtons, liveTracks: afterStop1.t2.liveTracks }, q4: { streamButtons: afterStop1.q4.dom.streamButtons, activeRoutes: afterStop1.q4.diag.activeRoutes } },
        rmsAfterStop1: rmsAfterStop1.map(x => ({ name: x.name, ok: x.ok, rms: x.rms })),
        soundOutbound: r03T1SoundOut ? { sender: r03T1SoundOut.senderKind, packetsSent: r03T1SoundOut.packetsSent, active: r03T1SoundOut.active ?? null, windowDeltaPackets: r03T1SoundOut.windowDelta?.packetsSent ?? null } : null,
        stopSoundOutbound: stop1.soundOutbound || null,
        r03Signal: rounds.R03.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak })),
      },
      roundId: 'R03',
    });

    // ================================================================ Share cycle 2: QA-T2 shares, QA-Q4 watches
    await ev(env, SHARER2, pfInstallFakeDisplay);
    const shareUi2 = await ev(env, SHARER2, pfPrepareShareUi);
    const start2 = await ev(env, SHARER2, pfStartFakeShare);
    await env.waitForAll(() => {
      const p = [...peers.values()].find(x => x.name === 'QA-T2');
      const btn = [...document.querySelectorAll('#streams button')].find(b => (b.textContent || '').includes('QA-T2'));
      return !!p && p.screen === true && p.sound === true && !!btn;
    }, { clients: [T1, Q3, Q4, Q5], label: 'remote clients see QA-T2 screen+sound state and real watch button', timeoutMs: 15000 });
    const watch2 = await ev(env, VIEWER2, pfWatchShare, { sharerName: SHARER2 });
    await env.waitFor(SHARER2, () => {
      const d = audioDiagnostics();
      return !!tracks.screen && !!tracks.sound && tracks.screen.waiting === false && senders.screen?.track?.id === tracks.screen.id && senders.sound?.track?.id === tracks.sound.id
        && d.output.state === 'running' && d.routes.length === 4;
    }, { label: 'QA-T2 share publication woken by viewer: senders attached, output running', timeoutMs: 15000 });
    await env.waitFor(VIEWER2, () => {
      const p = [...peers.values()].find(x => x.name === 'QA-T2');
      return !!p && !!p.tracks?.screen && p.tracks.screen.readyState === 'live' && p.share?.video && p.share.video.videoWidth > 0
        && !!p.tracks?.sound && p.tracks.sound.readyState === 'live' && p.audioRoutes?.sound?.element && !p.audioRoutes.sound.element.paused
        && !!document.querySelector('#shares input.shareVolume');
    }, { label: 'QA-Q4 watching: screen video decoding + shared sound route playing + share sound UI', timeoutMs: 15000 });
    await env.sleep(700);
    const videoSharer2 = await ev(env, SHARER2, pfVideoStats);
    const videoViewer2 = await ev(env, VIEWER2, pfVideoStats);
    const snapShare2 = { t2: await snap(env, T2), q4: await snap(env, Q4), t1: await snap(env, T1), q3: await snap(env, Q3), q5: await snap(env, Q5) };
    const rmsShare2 = await routes(env, VIEWER2, [{ name: T1, kind: 'mic', ms: 420 }, { name: Q5, kind: 'mic', ms: 320 }]);
    await chk(env, {
      id: 'WEB-SHARE-0605', category: 'share', name: 'Share 2 start (second cycle, QA-T2 shares, QA-Q4 watches): real #screen path with second synthetic display stand-in, SFU forwards, QA-Q4 real watch click attaches screen video + separate shared-sound route; QA-T1 QA-Q3 QA-Q5 remain non-viewers with 4 mic routes and no share tracks/routes; all 5 clients voice audible',
      ok: start2.reached === true && start2.fixture?.synthetic === true && start2.fixture.framesDrawn > 0
        && start2.self.tracksAreFixture === true && start2.self.screenReadyState === 'live' && start2.self.soundReadyState === 'live' && start2.self.screenWaiting === true
        && start2.self.liveTracks.screen === true && start2.self.liveTracks.sound === true && start2.self.liveTracks.mic === true
        && watch2.reached === true && watch2.buttonFound === true && watch2.watchingSharer === true
        && watch2.tracks.screenReadyState === 'live' && watch2.tracks.soundReadyState === 'live'
        && watch2.soundRoute?.kind === 'sound' && watch2.soundRoute.level === 1 && watch2.soundRoute.targetGain === 1 && close(watch2.soundRoute.gainNodeValue, 1, 0.08) && watch2.soundRoute.reason === 'ok'
        && watch2.shareBox?.videoConnected === true && watch2.shareBox?.hasSoundButton === true && watch2.shareBox?.hasSoundRange === true
        && (peerBy(snapShare2.q4, T2)?.share?.videoWidth || 0) > 0 && peerBy(snapShare2.q4, T2)?.share?.videoConnected === true
        && (videoSharer2.up || []).some(v => !v.audio && v.framesEncoded > 0 && v.bytesSent > 0)
        && (videoViewer2.down || []).some(v => v.framesDecoded > 0 && v.bytesReceived > 0)
        && snapShare2.t2.self?.senderTrackMatchesOwn?.screen === true && snapShare2.t2.self?.senderTrackMatchesOwn?.sound === true
        && snapShare2.q4.diag.activeRoutes === 5 && snapShare2.q4.dom.audios === 5 && snapShare2.q4.dom.shareBoxes === 1 && snapShare2.q4.dom.sharesHidden === false
        && snapShare2.q4.routes.filter(r => r.kind === 'mic').every(r => r.reason === 'ok' && r.targetGain === 2)
        && routeBy(snapShare2.q4, T2, 'sound')?.targetGain === 1 && routeBy(snapShare2.q4, T2, 'sound')?.reason === 'ok'
        && snapShare2.t1.diag.activeRoutes === 4 && snapShare2.q3.diag.activeRoutes === 4 && snapShare2.q5.diag.activeRoutes === 4
        && snapShare2.t1.liveTracks.screen === false && snapShare2.t1.liveTracks.sound === false && snapShare2.q3.dom.shareBoxes === 0 && snapShare2.q5.dom.shareBoxes === 0
        && snapShare2.t1.dom.streamButtons >= 1 && snapShare2.q3.dom.streamButtons >= 1 && snapShare2.q5.dom.streamButtons >= 1
        && snapShare2.q3.dom.shareBoxes === 0 && snapShare2.q3.liveTracks.screen === false && snapShare2.q3.liveTracks.sound === false
        && rmsShare2.find(x => x.name === T1)?.rms > 0.2 && rmsShare2.find(x => x.name === Q5)?.rms < 0.02
        && snapShare2.q5.diag.output.state === 'running' && snapShare2.t1.diag.output.state === 'running',
      expected: {
        cycle: 2, sharer: T2, viewer: Q4,
        shareStart: { fixture: 'canvas.captureStream(15) + oscillator amp 0.10 (second synthetic stand-in)', tracks: { screen: 'live', sound: 'live' }, waitingForViewerFirst: true, liveTracks: { mic: true, screen: true, sound: true } },
        viewer: { watched: true, screenVideo: 'live + decoded frames', soundRoute: { kind: 'sound', level: 1, targetGain: 1, gain: 1, reason: 'ok' }, activeRoutes: 5, audios: 5, shareBoxes: 1 },
        nonViewers: { [T1]: { activeRoutes: 4, shareTracks: false, shareBoxes: 0, watchButton: true }, [Q3]: { activeRoutes: 4, shareTracks: false, shareBoxes: 0, watchButton: true }, [Q5]: { activeRoutes: 4, shareTracks: false, shareBoxes: 0, watchButton: true } },
        voice: { t1RouteRmsMin: 0.2, quietQ5RmsMax: 0.02 },
      },
      actual: {
        shareUi: shareUi2, start: start2, watch: watch2,
        video: { sharerUp: (videoSharer2.up || []).filter(v => v.audio !== true), viewerDown: videoViewer2.down || [] },
        snapshots: { t2: { liveTracks: snapShare2.t2.liveTracks, dormant: snapShare2.t2.dormantSendTransceivers, activeRoutes: snapShare2.t2.diag.activeRoutes, senderMatchesOwn: snapShare2.t2.self?.senderTrackMatchesOwn }, q4: { activeRoutes: snapShare2.q4.diag.activeRoutes, audios: snapShare2.q4.dom.audios, shareBoxes: snapShare2.q4.dom.shareBoxes, routes: snapShare2.q4.routes.map(r => ({ peer: r.peerName, kind: r.kind, level: r.level, targetGain: r.targetGain, gain: r.gainNodeValue, reason: r.reason })) }, t1: { activeRoutes: snapShare2.t1.diag.activeRoutes, liveTracks: snapShare2.t1.liveTracks, shareBoxes: snapShare2.t1.dom.shareBoxes, streamButtons: snapShare2.t1.dom.streamButtons }, q3: { activeRoutes: snapShare2.q3.diag.activeRoutes, liveTracks: snapShare2.q3.liveTracks, shareBoxes: snapShare2.q3.dom.shareBoxes, streamButtons: snapShare2.q3.dom.streamButtons }, q5: { activeRoutes: snapShare2.q5.diag.activeRoutes, liveTracks: snapShare2.q5.liveTracks, shareBoxes: snapShare2.q5.dom.shareBoxes, streamButtons: snapShare2.q5.dom.streamButtons } },
        rmsShare2: rmsShare2.map(x => ({ name: x.name, ok: x.ok, rms: x.rms })),
      },
      roundId: 'R04',
    });

    const matrix2 = await ev(env, VIEWER2, pfShareSoundMatrix, { sharerName: SHARER2, voiceNames: [T1], measureMs: 360 });
    rounds.R04 = await measureRound(env, { roundId: 'R04', phase: 'action-share-active-2', expectedRoutes: { T1: 4, T2: 4, Q3: 4, Q4: 5, Q5: 4 }, extra: { action: 'QA-T2 shares (synthetic display stand-in), QA-Q4 watches; shared sound route active', expectedRoutes: { T1: 4, T2: 4, Q3: 4, Q4: 5, Q5: 4 } } });
    await verifyRound(env, rounds.R04, {
      scenario: '06', tag: 'R04', present: ALL, left: [],
      perClient: {
        [T1]: { signal: bounds[T1], audio: { outboundTargets: [{ senderKind: 'mic', targetBitrate: 32000 }], allowedKinds: ['sound'] } },
        [T2]: {
          liveTracks: { mic: true, screen: true, sound: true }, dormant: { mic: false, screen: false, sound: false },
          signal: bounds[T2],
          audio: { outboundTargets: [{ senderKind: 'mic', targetBitrate: 32000 }, { senderKind: 'sound', targetBitrate: 96000, minPackets: 1, requireGrowth: false }] },
        },
        [Q3]: { signal: bounds[Q3] },
        [Q4]: {
          expectedRoutes: 5,
          soundRoute: { expected: true, level: 1, targetGain: 1, reason: 'ok' },
          signal: viewerBounds(Q4),
          routeSignals: { count: 5, speakingMinRms: 0.02, quietMaxRms: 0.02 },
          continuity: { routesCreated: 1, sourcesCreated: 1, elementsCreated: 1, auditSourcesCreated: 1 },
        },
        [Q5]: { signal: bounds[Q5] },
      },
    });
    await env.throwIfFailed();
    const r04q4 = obj(rounds.R04, Q4), r04t2 = obj(rounds.R04, T2);
    const r04T1SoundOut = (obj(rounds.R04, T1)?.rtp?.outbound || []).find(o => o.senderKind === 'sound') || null;
    await chk(env, {
      id: 'WEB-SHARE-0606', category: 'gain', name: 'Shared-sound matrix cycle 2 (QA-Q4 watching QA-T2): range 100->50 + shared mute button affect only QA-T2 shared sound (0.5x then 0; reason=share-muted) while QA-T2 and QA-T1 member voice routes stay gain 2/full RMS; unmute/restore 100; no route/Source churn; real SFU RTP has 1 sound + 4 mic inbound rows on viewer and 96000 bps sound sender on QA-T2',
      ok: matrix2.error === undefined && matrix2.steps?.length === 5
        && matrix2.steps.map(s => s.step).join(',') === 'before,volume50,muted,unmuted,restored100'
        && (() => { const s = Object.fromEntries(matrix2.steps.map(x => [x.step, x])); const rte = (st, kind, name) => st.routes.find(r => r.kind === kind && r.name === name); const rms = (st, kind, name) => st.rms.find(x => x.kind === kind && x.name === name)?.rms; const baseSound = rms(s.before, 'sound', T2), baseT2 = rms(s.before, 'mic', T2), baseT1 = rms(s.before, 'mic', T1);
          return baseSound > 0.04 && baseT2 > 0.15 && baseT1 > 0.2
            && rte(s.before, 'sound', T2).targetGain === 1 && close(rte(s.before, 'sound', T2).gainNodeValue, 1, 0.08)
            && rte(s.volume50, 'sound', T2).targetGain === 0.5 && close(rte(s.volume50, 'sound', T2).gainNodeValue, 0.5, 0.05)
            && rms(s.volume50, 'sound', T2) / baseSound > 0.42 && rms(s.volume50, 'sound', T2) / baseSound < 0.58
            && rte(s.muted, 'sound', T2).targetGain === 0 && rte(s.muted, 'sound', T2).gainNodeValue < 0.03 && rms(s.muted, 'sound', T2) < 0.0008
            && rte(s.muted, 'sound', T2).reason === 'share-muted' && rte(s.muted, 'sound', T2).shareMuted === true && s.muted.summary === 'share-muted'
        && rte(s.muted, 'mic', T2).reason === 'ok' && rte(s.muted, 'mic', T2).targetGain === 2 && rms(s.muted, 'mic', T2) > 0.15
            && rte(s.muted, 'mic', T1).reason === 'ok' && rte(s.muted, 'mic', T1).targetGain === 2 && rms(s.muted, 'mic', T1) > 0.2
            && rte(s.unmuted, 'sound', T2).targetGain === 0.5 && close(rte(s.unmuted, 'sound', T2).gainNodeValue, 0.5, 0.05) && s.unmuted.summary === 'ok'
            && rms(s.unmuted, 'sound', T2) / baseSound > 0.42 && rms(s.unmuted, 'sound', T2) / baseSound < 0.58
            && rte(s.restored100, 'sound', T2).targetGain === 1 && close(rte(s.restored100, 'sound', T2).gainNodeValue, 1, 0.08)
            && rms(s.restored100, 'sound', T2) / baseSound > 0.8 && rms(s.restored100, 'sound', T2) / baseSound < 1.2
            && ['before', 'volume50', 'muted', 'unmuted', 'restored100'].every(k => Math.abs(rms(s[k], 'mic', T2) / baseT2 - 1) < 0.25 && Math.abs(rms(s[k], 'mic', T1) / baseT1 - 1) < 0.25 && rte(s[k], 'mic', T2).targetGain === 2 && rte(s[k], 'mic', T1).targetGain === 2)
            && ['before', 'volume50', 'muted', 'unmuted', 'restored100'].every(k => s[k].routesCreated === s.before.routesCreated && s[k].routesReleased === s.before.routesReleased && s[k].sourcesCreated === s.before.sourcesCreated && s[k].sourcesReleased === s.before.sourcesReleased); })()
        && (r04q4?.rtp?.inbound || []).length === 5 && (r04q4?.rtp?.inbound || []).filter(r => r.trackKind === 'sound').length === 1 && (r04q4?.rtp?.inbound || []).filter(r => r.trackKind === 'mic').length === 4
        && (r04q4?.rtp?.inbound || []).every(r => r.packetsLost === 0 && r.packetsReceived > 0)
        && (r04t2?.rtp?.outbound || []).some(o => o.senderKind === 'sound' && o.targetBitrate === 96000 && o.packetsSent > 0)
        && (r04t2?.rtp?.outbound || []).some(o => o.senderKind === 'mic' && o.targetBitrate === 32000 && o.packetsSent > 0)
        && (r04T1SoundOut === null || r04T1SoundOut.active === false || r04T1SoundOut.windowDelta == null || r04T1SoundOut.windowDelta.packetsSent === 0)
        && r04q4?.signal?.meanRms >= viewerBounds(Q4).meanRmsMin && r04q4?.signal?.meanRms <= viewerBounds(Q4).meanRmsMax && r04q4?.signal?.silentWindows === 0 && r04q4?.signal?.peak < 1.0,
      expected: {
        steps: ['before', 'volume50', 'muted', 'unmuted', 'restored100'],
        sharedSound: { at50: { gain: 0.5, rmsRatio: '0.42-0.58' }, muted: { targetGain: 0, rmsMax: 0.0008, reason: 'share-muted' }, restored: { gain: 1, rmsRatio: '0.8-1.2' } },
        voiceIndependent: { t2Mic: 'gain 2, full RMS', t1Mic: 'gain 2, full RMS' },
        noRouteOrSourceChurn: true,
        rtp: { viewerInboundRows: 5, soundRows: 1, micRows: 4, packetsLost: 0, sharerSoundOutboundBitrate: 96000 },
        priorSharerSoundOutbound: 'QA-T1 share-1 sound sender absent or inactive/frozen (not sending) while QA-T2 shares',
      },
      actual: {
        matrix: { steps: (matrix2.steps || []).map(s => ({ step: s.step, rangeValue: s.rangeValue, summary: s.summary, share: s.share, routes: s.routes, rms: s.rms })), errors: matrix2.errors },
        rtp: { q4Inbound: (r04q4?.rtp?.inbound || []).map(r => ({ kind: r.trackKind, packets: r.packetsReceived, lost: r.packetsLost, deltaPackets: r.windowDelta?.packetsReceived ?? null })), t2Outbound: (r04t2?.rtp?.outbound || []).map(o => ({ sender: o.senderKind, packetsSent: o.packetsSent, targetBitrate: o.targetBitrate, deltaPackets: o.windowDelta?.packetsSent ?? null })) },
        t1SoundOutbound: r04T1SoundOut ? { packetsSent: r04T1SoundOut.packetsSent, active: r04T1SoundOut.active ?? null, windowDeltaPackets: r04T1SoundOut.windowDelta?.packetsSent ?? null } : null,
        r04Signal: rounds.R04.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak })),
      },
      roundId: 'R04',
    });

    // --- stop share 2 through the real #screen button ---
    const stop2 = await ev(env, SHARER2, pfStopShare, { sharerName: SHARER2 });
    await env.waitForAll(() => {
      const p = [...peers.values()].find(x => x.name === 'QA-T2');
      const d = audioDiagnostics();
      return (!p || (p.screen === false && !p.tracks?.screen && !p.tracks?.sound && !p.audioRoutes?.sound))
        && !tracks.screen && !tracks.sound && (!senders.screen || !senders.screen.track) && (!senders.sound || !senders.sound.track)
        && document.querySelectorAll('#streams button').length === 0 && document.getElementById('shares').hidden === true
        && d.output.state === 'running' && d.routes.length === 4 && d.routes.every(r => r.kind === 'mic' && r.reason === 'ok');
    }, { clients: ALL, label: 'share 2 stopped: no share tracks/routes/buttons, 4 ok mic routes, output running', timeoutMs: 15000 });
    await env.sleep(500);
    const afterStop2 = { t2: await snap(env, T2), q4: await snap(env, Q4), t1: await snap(env, T1), q3: await snap(env, Q3), q5: await snap(env, Q5) };
    const rmsAfterStop2 = await routes(env, Q4, [{ name: T1, kind: 'mic', ms: 420 }, { name: T2, kind: 'mic', ms: 420 }, { name: Q3, kind: 'mic', ms: 320 }]);

    rounds.R05 = await measureRound(env, { roundId: 'R05', phase: 'action-share-stopped-2', extra: { action: 'QA-T2 real #screen stop share after viewer QA-Q4 watched', expectedRoutes: 4 } });
    await verifyRound(env, rounds.R05, {
      scenario: '06', tag: 'R05', present: ALL, left: [],
      perClient: {
        [T1]: { signal: bounds[T1], audio: { outboundTargets: [{ senderKind: 'mic', targetBitrate: 32000 }], allowedKinds: ['sound'] } },
        [T2]: { signal: bounds[T2], audio: { outboundTargets: [{ senderKind: 'mic', targetBitrate: 32000 }], allowedKinds: ['sound'] } },
        [Q3]: { signal: bounds[Q3] },
        [Q4]: { signal: bounds[Q4], continuity: { routesReleased: 1, sourcesReleased: 1, elementsReleased: 1, auditSourcesDisconnected: 1 } },
        [Q5]: { signal: bounds[Q5] },
      },
    });
    await env.throwIfFailed();
    const r05T1SoundOut = (obj(rounds.R05, T1)?.rtp?.outbound || []).find(o => o.senderKind === 'sound') || null;
    const r05T2SoundOut = (obj(rounds.R05, T2)?.rtp?.outbound || []).find(o => o.senderKind === 'sound') || null;
    await chk(env, {
      id: 'WEB-SHARE-0607', category: 'share', name: 'Share 2 real #screen stop: QA-T2 screen/sound tracks ended, senders cleared, liveTracks screen/sound=false, dormant screen/sound=true; QA-Q4 releases shared-sound route (activeRoutes 5->4, +1 released) and share UI; all 5 clients back to 4 mic routes / no share state; voice stays audible everywhere; two share cycles completed with no lingering share tracks/routes/nodes',
      ok: stop2.reached === true && stop2.before.tracksAreFixture === true && stop2.before.liveTracks.screen === true && stop2.before.liveTracks.sound === true
        && stop2.after.liveTracks.mic === true && stop2.after.liveTracks.screen === false && stop2.after.liveTracks.sound === false
        && stop2.after.screenText === '共享屏幕' && stop2.after.senderScreenHasTrack === false && stop2.after.senderSoundHasTrack === false
        && stop2.after.dormantSendTransceivers.mic === false && stop2.after.dormantSendTransceivers.screen === true && stop2.after.dormantSendTransceivers.sound === true
        && stop2.after.fixture?.videoTrackReadyState === 'ended' && stop2.after.fixture?.audioTrackReadyState === 'ended'
        && stop2.after.activeRoutes === 4 && stop2.after.routeKinds.every(k => k === 'mic') && stop2.after.summary === 'ok' && stop2.after.shareStatsHidden === true
        && afterStop2.t2.diag.activeRoutes === 4 && afterStop2.t2.dom.audios === 4 && afterStop2.t2.liveTracks.screen === false && afterStop2.t2.liveTracks.sound === false
        && afterStop2.t2.dom.streamButtons === 0 && afterStop2.t2.dom.sharesHidden === true
        && afterStop2.q4.diag.activeRoutes === 4 && afterStop2.q4.dom.audios === 4 && afterStop2.q4.diag.counters.routesReleased === 1 && afterStop2.q4.diag.counters.sourcesReleased === 1
        && afterStop2.q4.dom.shareBoxes === 0 && afterStop2.q4.dom.sharesHidden === true && afterStop2.q4.dom.streamButtons === 0
        && afterStop2.q4.diag.recentRoutes.some(r => r.kind === 'sound' && r.peerName === T2)
        && afterStop2.t1.liveTracks.screen === false && afterStop2.t1.liveTracks.sound === false && afterStop2.t1.dom.streamButtons === 0
        && afterStop2.q3.dom.streamButtons === 0 && afterStop2.q5.dom.streamButtons === 0
        && afterStop2.t1.diag.activeRoutes === 4 && afterStop2.q3.diag.activeRoutes === 4 && afterStop2.q5.diag.activeRoutes === 4
        && rmsAfterStop2.find(x => x.name === T1)?.rms > 0.2 && rmsAfterStop2.find(x => x.name === T2)?.rms > 0.15 && rmsAfterStop2.find(x => x.name === Q3)?.rms < 0.02
        && rounds.R05.clients.every(c => c.signal?.meanRms > 0.02 && c.signal?.silentWindows === 0 && c.signal?.peak < 1.0)
        && rounds.R05.clients.every(c => c.graph?.liveTracks?.screen === false && c.graph?.liveTracks?.sound === false && c.graph?.activeRoutes === 4 && (c.rtp?.inbound || []).every(r => r.trackKind === 'mic'))
        // Post-stop sender-stopped proof for QA-T2 (share 2) via two frozen outbound
        // samples; QA-T1's sound row was already verified frozen (delta 0) in R04.
        && stop2.soundOutbound?.stopped === true
        && (r05T1SoundOut === null || r05T1SoundOut.windowDelta == null || r05T1SoundOut.windowDelta.packetsSent === 0)
        && rounds.R05.clients.every(c => c.graph?.sharedSoundNodes === 0 && c.graph?.mediaDestinationsForRemote === 0 && c.graph?.mediaElementSources === 0),
      expected: {
        sharerAfterStop: { liveTracks: { mic: true, screen: false, sound: false }, dormant: { mic: false, screen: true, sound: true }, sendersHaveTracks: false, fixtureTracks: 'ended', button: '共享屏幕', activeRoutes: 4 },
        viewerAfterStop: { activeRoutes: 4, audios: 4, shareBoxes: 0, sharesHidden: true, routesReleasedDelta: 1, sourcesReleasedDelta: 1, recentSoundRouteReleased: true, noShareTrackSource: true },
        others: { streamButtons: 0, activeRoutes: 4, liveTracks: { mic: true, screen: false, sound: false } },
        audio: { t1RmsMin: 0.2, t2RmsMin: 0.15, quietQ3RmsMax: 0.02, allClientsMaster: '>0.02, silentWindows=0, peak<1.0' },
        shareNodes: { sharedSoundNodes: 0, mediaDestinationsForRemote: 0, mediaElementSources: 0 },
        soundOutbound: 'QA-T2 sound sender post-stop samples frozen/absent (stopped); QA-T1 sound row frozen at R04 (delta 0) and at R05; mic senders continue with growth',
      },
      actual: {
        stop: stop2, after: { t2: { activeRoutes: afterStop2.t2.diag.activeRoutes, audios: afterStop2.t2.dom.audios, liveTracks: afterStop2.t2.liveTracks, streamButtons: afterStop2.t2.dom.streamButtons, sharesHidden: afterStop2.t2.dom.sharesHidden }, q4: { activeRoutes: afterStop2.q4.diag.activeRoutes, audios: afterStop2.q4.dom.audios, shareBoxes: afterStop2.q4.dom.shareBoxes, sharesHidden: afterStop2.q4.dom.sharesHidden, streamButtons: afterStop2.q4.dom.streamButtons, routesReleased: afterStop2.q4.diag.counters.routesReleased, sourcesReleased: afterStop2.q4.diag.counters.sourcesReleased, recentRoutes: afterStop2.q4.diag.recentRoutes.map(r => ({ peer: r.peerName, kind: r.kind, endReason: r.endReason, reason: r.reason })) }, t1: { liveTracks: afterStop2.t1.liveTracks, streamButtons: afterStop2.t1.dom.streamButtons, activeRoutes: afterStop2.t1.diag.activeRoutes }, q3: { streamButtons: afterStop2.q3.dom.streamButtons, activeRoutes: afterStop2.q3.diag.activeRoutes }, q5: { streamButtons: afterStop2.q5.dom.streamButtons, activeRoutes: afterStop2.q5.diag.activeRoutes } },
        rmsAfterStop2: rmsAfterStop2.map(x => ({ name: x.name, ok: x.ok, rms: x.rms })),
        soundOutbound: {
          t1: r05T1SoundOut ? { packetsSent: r05T1SoundOut.packetsSent, active: r05T1SoundOut.active ?? null, windowDeltaPackets: r05T1SoundOut.windowDelta?.packetsSent ?? null } : null,
          t2: r05T2SoundOut ? { packetsSent: r05T2SoundOut.packetsSent, active: r05T2SoundOut.active ?? null, windowDeltaPackets: r05T2SoundOut.windowDelta?.packetsSent ?? null } : null,
        },
        stopSoundOutbound: stop2.soundOutbound || null,
        r05Signal: rounds.R05.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak })),
      },
      roundId: 'R05',
    });

    // ================================================================ final cleanup + release + GC
    const un1 = await ev(env, SHARER1, pfUninstallFakeDisplay);
    const un2 = await ev(env, SHARER2, pfUninstallFakeDisplay);
    for (const c of ALL) await ev(env, c, pfReleaseQa);
    await env.sleep(300);
    const leaveAllRes = await leaveAll(env);
    const gc = await gcAudit(env, { label: 'WEB-E2E-06 final' });
    const ga = assessGcAudit(gc);
    rounds.R90 = await measureRound(env, { roundId: 'R90', phase: 'after-release', present: [], left: ALL, export: true, sample: { master: false } });
    await checkReleaseRound(env, rounds.R90, { present: [], left: env.clientIds, gc, leave: leaveAllRes });
    await chk(env, {
      id: 'WEB-SHARE-0608', category: 'release', name: 'Final release after 2 share cycles: fake getDisplayMedia providers uninstalled, QA tone/taps cleaned, 5 clients real #leave, GC assessment passes (no live Source/Gain/output chain/DOM/route residues; no share tracks/routes/destinations lingering; documented closed AudioWorklet input-context retention bounded), after-release real exports work',
      ok: un1.installed === true && un2.installed === true && leaveAllRes.allLeft === true && gc.allCollected === true && ga.ok === true
        && rounds.R90.clients.every(c => c.diagnostics?.exported === true && c.diagnostics?.contractFailures?.length === 0)
        && roundCountsOk(env.result.rounds) === true,
      expected: { providersUninstalled: true, allLeft: true, gcAssessmentOk: true, afterReleaseExports: 5, shareCycles: 2, cyclesRecorded: 'R02/R03 (QA-T1->QA-Q3) + R04/R05 (QA-T2->QA-Q4)' },
      actual: { uninstall: { t1: un1, t2: un2 }, allLeft: leaveAllRes.allLeft, gc: { allCollected: gc.allCollected, assessmentOk: ga.ok, issues: ga.issues, perClient: ga.actual }, afterReleaseExports: rounds.R90.clients.map(c => ({ client: c.name, exported: c.diagnostics?.exported, failures: c.diagnostics?.contractFailures || [] })), rounds: env.result.rounds.map(r => ({ roundId: r.roundId, phase: r.phase, clients: r.clients.length, exports: r.clients.filter(c => c.diagnostics?.exported === true).length })) },
      roundId: 'R90',
    });
    await env.throwIfFailed();
    env.log('WEB-E2E-06 completed: all rounds verified');
  },
};

function roundCountsOk(rounds) {
  const get = rid => rounds.find(r => r.roundId === rid);
  return !!get('R02') && !!get('R03') && !!get('R04') && !!get('R05')
    && get('R02').clients.find(c => c.name === Q3)?.graph?.activeRoutes === 5
    && get('R02').clients.find(c => c.name === T1)?.graph?.liveTracks?.screen === true
    && get('R03').clients.find(c => c.name === Q3)?.graph?.activeRoutes === 4
    && get('R04').clients.find(c => c.name === Q4)?.graph?.activeRoutes === 5
    && get('R04').clients.find(c => c.name === T2)?.graph?.liveTracks?.screen === true
    && get('R05').clients.find(c => c.name === Q4)?.graph?.activeRoutes === 4;
}
