// Real-browser regression for the reported "5 people in a voice room stutters" case.
//
// One local participant (self mic ON) + four remote participants whose mics are all
// ON, with all remote members boosted to 200%. Only one remote participant is loud;
// the other three open mics carry near-silence. The regression target is the audio
// graph, not a synthetic glitch counter:
//   * each remote WebRTC/MediaStream track must be pulled by exactly ONE app
//     MediaStreamAudioSourceNode (its route) - the v15-beta1 speechMeter opened a
//     second one per remote mic, and the v14 fallback meter opened another for the
//     outgoing input track;
//   * the talking halo must still work, driven by a passive AnalyserNode attached to
//     the route source in the same output AudioContext;
//   * the self mic halo must tap the existing input processor, not a second source
//     on the outgoing mic track;
//   * a boosted 200% remote voice remains audible and below full scale.
export default {
  id: 'five-mics',
  title: '5 人房间复现（本机开麦 + 4 路远端全开麦、全员 200%）：每路远端仅 1 个路由 Source、无重复 SpeechMeter Source；说话高亮与 200% 播放仍正常',
  tags: [
    '真实 Chrome 中执行（真实 app.js 统一路由、真实 AnalyserNode、真实 fake 麦克风输入处理器）',
    '合成音频（4 条 WebAudio oscillator→MediaStreamDestination 远端麦克风轨；1 路说话 + 3 路近静音开麦）',
    '页面内 receive/attach + 真实 #mic 点击 + 清除 15s 媒体 watchdog（本地信令桩，无 SFU）；无故障注入',
  ],
  async run(ctx) {
    const { recorder: r, callPageFn, delay } = ctx;
    const page = await ctx.openAppPage({ join: true });

    // Self mic ON so the room is 5 participants with all five microphones open.
    await callPageFn(page, () => { document.getElementById('mic').click(); return true; });
    await ctx.waitForPage(page, () => {
      const p = processors.get(tracks.mic);
      return !!tracks.mic && tracks.mic.readyState === 'live' && !!p && (!!p.gate || !!p.gain);
    }, { timeoutMs: 12000, label: 'self microphone and input processor ready' });

    const specs = [
      { id: 'qa-five-0', name: 'QA五人-说话', freq: 220, amp: 0.25 },
      { id: 'qa-five-1', name: 'QA五人-开麦1', freq: 330, amp: 0.0001 },
      { id: 'qa-five-2', name: 'QA五人-开麦2', freq: 440, amp: 0.0001 },
      { id: 'qa-five-3', name: 'QA五人-开麦3', freq: 550, amp: 0.0001 },
    ];

    const setup = await callPageFn(page, async voiceSpecs => {
      const voices = [];
      for (let i = 0; i < voiceSpecs.length; i++) {
        const spec = voiceSpecs[i];
        const info = { id: spec.id, avatar: i % 6, name: spec.name, ch: 0, mic: true, screen: false, sound: false, ptt: false, deaf: false };
        receive({ t: 'peer', info });
        const tone = await __qa.makeTone({ freq: spec.freq, amp: spec.amp, tag: spec.id });
        const p = peers.get(spec.id);
        attach(p, 'mic', __qa.trackOf(tone.id));
        // User scenario: some teammates were raised above 100%; use 200% on all four
        // remote mics for the worst case, with only the first one speaking loudly.
        p.level = 2; setAudioGain(p.audios.mic, 2);
        voices.push({ peerId: spec.id, toneId: tone.id, trackId: tone.trackId, freq: spec.freq, amp: spec.amp });
      }
      return {
        voices,
        self: {
          peerId: self.id, trackId: tracks.mic?.id || null, rawTrackId: processors.get(tracks.mic)?.raw?.id || null,
          processorReady: processors.has(tracks.mic), gateNode: !!processors.get(tracks.mic)?.gate,
        },
      };
    }, specs);

    await ctx.waitForPage(page, () => {
      const d = audioDiagnostics();
      return d.activeRoutes === 4 && d.output.state === 'running' &&
        d.routes.length === 4 &&
        d.routes.every(x => x.anchorPaused === false && x.currentTime > 0.15 && Math.abs(x.gainNodeValue - 2) < 0.15);
    }, { timeoutMs: 12000, label: 'four remote mics (200%) playing in five-person room' });

    // Talking halo must still come from the real route graph.
    await ctx.waitForPage(page, () => {
      const p = peers.get('qa-five-0');
      return p?.speaking === true && p?.main?.box?.classList.contains('talk') === true;
    }, { timeoutMs: 6000, label: 'loud remote talker halo active' });
    await delay(450);

    const tap = await callPageFn(page, () => __qa.tapMaster());
    r.ok('QA Analyser 成功接入 master bus/limiter/final 输出（零增益支路，不改应用路由）', tap.ok === true, JSON.stringify(tap));
    await delay(300);
    const windows = [];
    windows.push(await callPageFn(page, () => __qa.measureMaster(900)));
    await delay(200);
    windows.push(await callPageFn(page, () => __qa.measureMaster(900)));
    await delay(200);
    windows.push(await callPageFn(page, () => __qa.measureMaster(700)));

    const remoteIds = setup.voices.map(v => v.trackId);
    const facts = await callPageFn(page, ({ remoteIds, selfTrackId, rawSelfTrackId }) => {
      const d = audioDiagnostics(), a = __qa.snapshot();
      const remote = remoteIds.map(id => {
        const sources = a.sourceDetails.filter(s => s.trackIds.includes(id));
        return {
          trackId: id,
          sources: sources.length,
          liveSources: sources.filter(s => s.alive && !s.disconnected).length,
          routeSources: sources.filter(s => s.hasRouteGain).length,
          meterSources: sources.filter(s => !s.hasRouteGain).length,
          kinds: sources.map(s => s.kind),
        };
      });
      const nonRoute = a.sourceDetails.filter(s => !s.hasRouteGain);
      const selfTrackSources = selfTrackId ? a.sourceDetails.filter(s => s.trackIds.includes(selfTrackId)) : [];
      const selfPeer = peers.get(self.id);
      return {
        diag: {
          activeRoutes: d.activeRoutes, gains: d.gains, streamSources: d.streamSources,
          mediaElementSources: d.mediaElementSources, summary: d.summary.reason, output: d.output.state,
          routes: d.routes.map(x => ({ peerId: x.peerId, level: x.level, targetGain: x.targetGain, gainNodeValue: x.gainNodeValue, anchorPaused: x.anchorPaused, anchorMuted: x.anchorMuted, reason: x.reason })),
        },
        peers: [...peers.values()].filter(p => p.id.startsWith('qa-five-')).map(p => ({
          peerId: p.id, mic: p.mic, level: p.level, speaking: p.speaking, talk: p.main.box.classList.contains('talk'),
          stopMeter: !!p.stopMeter, routeLevel: p.audioRoutes?.mic?.level ?? null, targetGain: p.audioRoutes?.mic?.targetGain ?? null,
          gainNodeValue: p.audioRoutes?.mic?.gainNodeValue ?? null, hasSpeechAnalyser: !!p.audioRoutes?.mic?.speechAnalyser,
          routeSourceIsStream: p.audioRoutes?.mic?.src?.constructor?.name === 'MediaStreamAudioSourceNode',
          anchorPaused: p.audios?.mic?.paused, anchorMuted: p.audios?.mic?.muted, trackId: p.tracks?.mic?.id || null,
        })),
        self: {
          peerId: self.id, micOn: !!tracks.mic, micLive: tracks.mic?.readyState || 'none', trackId: selfTrackId, rawTrackId: rawSelfTrackId,
          speaking: selfPeer?.speaking ?? null, talkClass: selfPeer?.main?.box?.classList.contains('talk') ?? null,
          stopMeter: !!selfPeer?.stopMeter, processorReady: processors.has(tracks.mic),
        },
        remote, nonRoute: nonRoute.map(s => ({ kind: s.kind, hasRouteGain: s.hasRouteGain, trackIds: s.trackIds, alive: s.alive, disconnected: s.disconnected })),
        selfTrackSources: selfTrackSources.map(s => ({ kind: s.kind, hasRouteGain: s.hasRouteGain })),
        audit: { appSourcesCreated: a.appSourcesCreated, appSourceKinds: a.appSourceKinds, counts: a.counts, errors: a.errors },
      };
    }, { remoteIds, selfTrackId: setup.self.trackId, rawSelfTrackId: setup.self.rawTrackId });

    // Mute the loud talker through the real peer-state path: halo must clear while
    // the route remains allocated (member mute is informational in this app).
    const mutedTalker = await callPageFn(page, async () => {
      receive({ t: 'state', info: { id: 'qa-five-0', avatar: 0, name: 'QA五人-说话', ch: 0, mic: false, screen: false, sound: false, ptt: false, deaf: false } });
      await __qa.sleep(550);
      const p = peers.get('qa-five-0');
      return { mic: p?.mic, speaking: p?.speaking, talkClass: p?.main?.box?.classList.contains('talk'), routeStillActive: !!p?.audioRoutes?.mic, activeRoutes: audioDiagnostics().activeRoutes };
    });

    const finalPeak = Math.max(...windows.map(w => w.finalPeak ?? w.postPeak));
    const finalRms = Math.max(...windows.map(w => w.finalRms ?? w.postRms));
    const minReduction = Math.min(...windows.map(w => w.limiterReductionDbMin ?? 0));
    r.evidence('setup', setup);
    r.evidence('tap', tap);
    r.evidence('windows', windows.map(w => ({
      ms: w.ms, prePeak: +w.prePeak.toFixed(4), finalPeak: +(w.finalPeak ?? w.postPeak).toFixed(4),
      finalRms: +(w.finalRms ?? w.postRms).toFixed(4), limiterReductionDbMin: w.limiterReductionDbMin,
    })));
    r.evidence('facts', { ...facts, sourceDetails: undefined });
    r.evidence('mutedTalker', mutedTalker);

    r.ok('5 人场景：本机开麦 + 4 路远端麦克风全部开麦（route=4，全部 ok，200%）',
      facts.diag.activeRoutes === 4 && facts.diag.summary === 'ok' && facts.diag.routes.length === 4 &&
      facts.diag.routes.every(x => x.level === 2 && x.targetGain === 2 && Math.abs(x.gainNodeValue - 2) < 0.15 && x.reason === 'ok') &&
      facts.peers.length === 4 && facts.peers.every(p => p.mic === true && p.trackId),
      JSON.stringify({ activeRoutes: facts.diag.activeRoutes, summary: facts.diag.summary, peers: facts.peers.map(p => ({ id: p.peerId, mic: p.mic, level: p.level, gain: p.gainNodeValue })) }));
    r.ok('本机麦克风与输入处理器已开：5 人中 5 个麦都开着', facts.self.micOn === true && facts.self.micLive === 'live' && facts.self.processorReady === true && facts.self.trackId != null, JSON.stringify(facts.self));

    // Core regression: exactly one app MediaStreamSource per remote mic track, and
    // that source is the route source. v15-beta1 had 2 per remote mic (route + speechMeter).
    r.ok('【核心回归】4 路远端音轨每路只有 1 个 App MediaStreamSource，且就是路由 Source；旧 speechMeter 重复源=0',
      facts.remote.length === 4 && facts.remote.every(x => x.sources === 1 && x.liveSources === 1 && x.routeSources === 1 && x.meterSources === 0 && x.kinds.join(',') === 'stream'),
      JSON.stringify(facts.remote));
    r.equal('全房间 App MediaStreamSource 总数=5（4 路由 + 1 本机输入采集），对照 v15-beta1 会多出 4 个远端 SpeechMeter Source',
      facts.audit.appSourcesCreated, 5);
    r.equal('非路由 App Source 仅 1 个：本机麦克风采集输入（不是远端电平表）',
      facts.nonRoute.length === 1 && facts.nonRoute[0].trackIds.includes(facts.self.rawTrackId) ? 1 : facts.nonRoute.length, 1);
    r.equal('本机 outgoing mic track 上无任何二次 MediaStreamSource（自身上榜电平走已有输入节点）',
      facts.selfTrackSources.length, 0);
    r.ok('本机输入说话电平表存在且处理器仍为真实 AudioWorklet gate（未破坏输入链）',
      facts.self.stopMeter === true && facts.self.processorReady === true,
      JSON.stringify({ stopMeter: facts.self.stopMeter, processorReady: facts.self.processorReady, speaking: facts.self.speaking }));
    r.ok('4 路远端均复用路由 Source 上的 Analyser（同一 outputCtx），且都是 MediaStreamAudioSourceNode；共享总线限幅仍在',
      facts.peers.every(p => p.hasSpeechAnalyser === true && p.routeSourceIsStream === true && p.stopMeter === true) && facts.diag.mediaElementSources === 0,
      JSON.stringify({ peers: facts.peers.map(p => ({ id: p.peerId, analyser: p.hasSpeechAnalyser, streamSource: p.routeSourceIsStream, stopMeter: p.stopMeter })), mediaElementSources: facts.diag.mediaElementSources }));

    // Halo still works and does not falsely mark the three open-but-silent mics.
    const talker = facts.peers.find(p => p.peerId === 'qa-five-0');
    const quiet = facts.peers.filter(p => p.peerId !== 'qa-five-0');
    r.ok('说话高亮仍工作：说话者 speaking=true 且 tile.talk=true',
      talker?.speaking === true && talker?.talk === true, JSON.stringify(talker));
    r.ok('其余 3 路“开麦但不说话”的远端不被误判为说话（speaking=false / 无 talk）',
      quiet.length === 3 && quiet.every(p => p.mic === true && p.speaking === false && p.talk === false), JSON.stringify(quiet));
    r.ok('说话者静音后高亮清除，且路由仍保留（member mute 语义不变）',
      mutedTalker.mic === false && mutedTalker.speaking === false && mutedTalker.talkClass === false && mutedTalker.routeStillActive === true && mutedTalker.activeRoutes === 4,
      JSON.stringify(mutedTalker));

    r.ok('真实 master 输出可听：3 个窗口最终 RMS 均 > 0.02，说话者 200% 播放未被重复源拖成静音',
      windows.every(w => (w.finalRms ?? w.postRms) > 0.02), `RMS=${windows.map(w => +(w.finalRms ?? w.postRms).toFixed(4)).join(', ')}`);
    r.below('【硬断言】最终输出峰值 < 1.0（无削波/爆音）', finalPeak, 1.0, `finalPeak=${finalPeak.toFixed(4)}（理论单路 0.25×2≈0.5）；limiter minReduction=${minReduction} dB`);
    r.equal('无未捕获页面/应用错误', (facts.audit.errors || []).length, 0);

    r.note('复现场景：5 人房间 = 本机 + 4 个远端成员；5 个麦全开；4 路远端均设 200% 音量；仅 1 人说话（amp 0.25），其余 3 路开麦但近静音（amp 0.0001）。');
    r.note('根因对照：v15-beta1 同场景会为每个远端 mic 额外调用 createMediaStreamSource 做 SpeechMeter（4 条重复源，且与本机输入/输出跨 AudioContext）；v14 还叠加 createMediaElementSource 用于 >100% 音量。本修复让说话高亮复用路由 Source 的 Analyser，并移除本机 meter 的二次 Source。');
    r.note('本组验证的是客户端音频图与真实信号输出；无 SFU 应答，不能替代线上 5 人真实 SFU/网络/声卡验收。');
  },
};
