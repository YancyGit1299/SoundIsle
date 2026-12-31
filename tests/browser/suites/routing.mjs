// 1) Unified remote WebAudio chain in the real app page, with real signal measurement.
export default {
  id: 'routing',
  title: '远端统一 WebAudio 链路：StreamSource→Gain→Bus→Limiter→输出、真实 RMS、默认 100% 经 WebAudio、100→200%、开麦与锚点自愈不中断、语音+共享声音同时',
  tags: [
    '真实 Chrome 中执行（真实 site/app.js 页面 + 真实 WebAudio 节点图 + AnalyserNode 实测 + fake 麦克风设备）',
    '合成音频（WebAudio oscillator→MediaStreamDestination 合成远端音轨）',
    '页面内 attach/receive 注入 + 清除 15s 媒体 watchdog（本地信令桩，无 SFU）；无故障注入',
  ],
  async run(ctx) {
    const { recorder: r, callPageFn, delay } = ctx;
    const page = await ctx.openAppPage({ join: true });

    // ---- Attach two synthetic remote routes: voice + shared sound ----
    const attached = await callPageFn(page, async () => {
      const voice = await __qa.attachTone('qa-voice', 'mic', { freq: 330, amp: 0.05, peer: { name: 'QA语音' } });
      const sound = await __qa.attachTone('qa-share', 'sound', { freq: 550, amp: 0.05, peer: { name: 'QA共享', screen: true, sound: true, mic: false } });
      return { voice, sound };
    });
    const ids = [attached.voice.trackId, attached.sound.trackId];
    await ctx.waitForPage(page, () => {
      const d = audioDiagnostics();
      return d.activeRoutes === 2 && d.output.state === 'running' && d.routes.length === 2 &&
        d.routes.every(x => x.anchorPaused === false && x.anchor && x.anchor.volume === 1 && x.currentTime > 0.2);
    }, { timeoutMs: 12000, label: 'two remote routes playing' });
    await ctx.waitForPage(page, () => {
      const p = peers.get('qa-voice');
      return p?.speaking === true && p?.main?.box?.classList.contains('talk') === true;
    }, { timeoutMs: 5000, label: 'remote speech halo driven by route analyser' });

    const first = await callPageFn(page, routeIds => {
      const d = audioDiagnostics(), s = audioRouteStats(), a = __qa.snapshot();
      return {
        diag: {
          activeRoutes: d.activeRoutes, activeElements: d.activeElements, anchorElements: d.anchorElements,
          streamSources: d.streamSources, mediaStreamSources: d.mediaStreamSources,
          mediaElementSources: d.mediaElementSources, activeMediaElementSources: d.activeMediaElementSources,
          gains: d.gains, sourcesCreated: d.sourcesCreated, sourcesReleased: d.sourcesReleased,
          elementsCreated: d.elementsCreated, routesCreated: d.routesCreated, routesReleased: d.routesReleased,
          output: {
            state: d.output.state, latencyHint: d.output.latencyHint, createCount: d.output.createCount,
            closeCount: d.output.closeCount, bus: d.output.bus, error: d.output.error, sinkSupported: d.output.sinkSupported,
          },
          summary: d.summary, unlockRequired: d.unlockRequired, unlockVisible: d.unlockVisible,
          routes: d.routes.map(x => ({
            peerId: x.peerId, kind: x.kind, sourceKind: x.sourceKind, anchorMuted: x.anchorMuted, anchorPaused: x.anchorPaused,
            anchor: x.anchor, routeMuted: x.routeMuted, effectiveMuted: x.effectiveMuted, muted: x.muted, volume: x.volume,
            currentTime: x.currentTime, readyState: x.readyState, level: x.level, targetGain: x.targetGain,
            gainNodeValue: x.gainNodeValue, reason: x.reason, reasons: x.reasons, chain: x.chain,
            contextState: x.contextState, outputCtxState: x.outputCtxState, childCount: undefined,
            playBlocked: x.playBlocked, playFailures: x.playFailures,
          })),
        },
        stats: {
          activeRoutes: s.activeRoutes, streamSources: s.streamSources, mediaElementSources: s.mediaElementSources,
          activeMediaElementSources: s.activeMediaElementSources, gains: s.gains, audioElements: s.audioElements, anchors: s.anchors,
        },
        audit: {
          counts: a.counts, appSourcesCreated: a.appSourcesCreated, sourceDetails: a.sourceDetails,
          appGainsCreated: a.appGainsCreated, appDestinationsCreated: a.appDestinationsCreated,
          appContextsAlive: a.appContextsAlive, playCalls: a.playCalls.length, errors: a.errors,
        },
        meters: [...audioRoutes.values()].map(route => ({
          peerId: route.peerId, kind: route.kind,
          hasSpeechAnalyser: !!route.speechAnalyser,
          analyserCtxSameAsRoute: !!route.speechAnalyser && route.speechAnalyser.context === route.ctx,
          routeHasOwnSource: !!route.src,
        })),
        speaking: [...peers.values()].filter(p => p.id.startsWith('qa-')).map(p => ({ peerId: p.id, mic: p.mic, speaking: p.speaking, talkClass: p.main.box.classList.contains('talk') })),
        graphs: routeIds.map(id => ({ trackId: id, info: __qa.routeInfo(id) })),
        anchors: __qa.audioElements(),
      };
    }, ids);
    r.evidence('firstSnapshot', {
      diag: first.diag, stats: first.stats,
      audit: { counts: first.audit.counts, appSourcesCreated: first.audit.appSourcesCreated, appGainsCreated: first.audit.appGainsCreated, appDestinationsCreated: first.audit.appDestinationsCreated, appContextsAlive: first.audit.appContextsAlive, playCalls: first.audit.playCalls },
      meters: first.meters, speaking: first.speaking, graphs: first.graphs, anchors: first.anchors,
    });

    const routeOf = peerId => first.diag.routes.find(x => x.peerId === peerId) || {};
    const voice = routeOf('qa-voice');
    const sound = routeOf('qa-share');
    const graphOf = trackId => first.graphs.find(g => g.trackId === trackId)?.info || {};
    const voiceGraph = graphOf(attached.voice.trackId);
    const soundGraph = graphOf(attached.sound.trackId);

    r.equal('2 条远端路由活跃', first.diag.activeRoutes, 2);
    r.equal('2 个 DOM 解码锚点；0 个 MediaElementSource', `${first.diag.activeElements}/${first.diag.mediaElementSources}`, '2/0');
    r.equal('活跃 WebAudio source 数=2（StreamSource），MediaElementSource=0', `${first.diag.streamSources}/${first.diag.mediaElementSources}`, '2/0');
    r.equal('活跃 Gain=2；audioRouteStats 同步', `${first.diag.gains}/${first.stats.gains}`, '2/2');
    r.equal('audioRouteStats: activeRoutes/streamSources/mediaElementSources/audioElements/anchors', [first.stats.activeRoutes, first.stats.streamSources, first.stats.mediaElementSources, first.stats.audioElements, first.stats.anchors].join(','), '2,2,0,2,2');
    r.ok('输出 AudioContext 单一、running、latencyHint=interactive、createCount=1、closeCount=0',
      first.diag.output.state === 'running' && first.diag.output.latencyHint === 'interactive' && first.diag.output.createCount === 1 && first.diag.output.closeCount === 0,
      JSON.stringify(first.diag.output));
    r.ok('共享总线/限幅器存在（bus gain=1、limiter ratio=12 且已连接）',
      first.diag.output.bus.exists === true && first.diag.output.bus.busGain === 1 && first.diag.output.bus.limiter?.ratio === 12,
      JSON.stringify(first.diag.output.bus));
    r.equal('默认 100% 下全部路由结论=ok；总体结论=ok', `${first.diag.summary.reason}/${voice.reason}/${sound.reason}`, 'ok/ok/ok');
    r.ok('默认 100% 未经元素音量直连：level=1、targetGain=1、GainNode≈1、a.volume=1、锚点恒 muted',
      voice.level === 1 && voice.targetGain === 1 && Math.abs(voice.gainNodeValue - 1) < 0.02 && voice.volume === 1 && voice.anchorMuted === true && voice.anchorPaused === false,
      JSON.stringify({ level: voice.level, targetGain: voice.targetGain, gainNodeValue: voice.gainNodeValue, volume: voice.volume, anchorMuted: voice.anchorMuted }));
    r.ok('共享声音路由同样 level=1/targetGain=1/GainNode≈1/a.volume=1/anchorMuted=true',
      sound.level === 1 && sound.targetGain === 1 && Math.abs(sound.gainNodeValue - 1) < 0.02 && sound.volume === 1 && sound.anchorMuted === true && sound.anchorPaused === false);
    for (const [label, route] of [['语音', voice], ['共享声音', sound]]) {
      r.equal(`${label} 路由 chain 标记：StreamSource、无 MediaElementSource、有锚点`, [route.chain?.sourceKind, route.chain?.streamSource, route.chain?.mediaElementSource, route.chain?.anchorElement, route.chain?.anchorMuted].join(','), 'MediaStreamAudioSourceNode,true,false,true,true');
      r.equal(`${label} 路由 sourceKind=MediaStreamAudioSourceNode`, route.sourceKind, 'MediaStreamAudioSourceNode');
      r.ok(`${label} 锚点播放中：volume=1、muted=true、paused=false、readyState>=2、srcObject/已连接`, route.anchor && route.anchor.volume === 1 && route.anchor.muted === true && route.anchor.paused === false && route.readyState >= 2 && route.anchor.srcObject === true && route.anchor.connected === true, JSON.stringify(route.anchor));
    }
    const routeSources = first.audit.sourceDetails.filter(s => s.hasRouteGain);
    const meterSources = first.audit.sourceDetails.filter(s => !s.hasRouteGain);
    r.equal('原型观测：活跃路由 MediaStreamSource=2 且都连到 GainNode（不依赖应用自报）', `${routeSources.filter(s => s.alive && !s.disconnected).length}/${routeSources.length}`, '2/2');
    r.equal('原型观测：无额外语音电平 MediaStreamSource（App Source=2 路由 + 0 电平表）', `${first.audit.appSourcesCreated}/${meterSources.length}`, '2/0');
    const voiceMeter = first.meters.find(m => m.peerId === 'qa-voice');
    const soundMeter = first.meters.find(m => m.peerId === 'qa-share');
    r.ok('语音说话高亮复用路由 Source 上的 Analyser（同 outputCtx，不新建媒体源）；共享声音无语音表',
      voiceMeter?.hasSpeechAnalyser === true && voiceMeter?.analyserCtxSameAsRoute === true && voiceMeter?.routeHasOwnSource === true && soundMeter?.hasSpeechAnalyser === false,
      JSON.stringify(first.meters));
    r.ok('真实语音路由电平驱动“说话中”高亮：qa-voice speaking=true 且 tile.talk；共享声音不亮',
      first.speaking.some(p => p.peerId === 'qa-voice' && p.mic === true && p.speaking === true && p.talkClass === true) &&
      first.speaking.some(p => p.peerId === 'qa-share' && p.speaking === false && p.talkClass === false),
      JSON.stringify(first.speaking));
    r.equal('原型观测：应用未调用 createMediaElementSource', first.audit.counts.mediaElementSources, 0);
    r.equal('原型观测：远端链路未创建 MediaStreamDestination（app-created=0）', first.audit.appDestinationsCreated, 0);
    for (const [label, graph] of [['语音', voiceGraph], ['共享声音', soundGraph]]) {
      r.equal(`${label} 真实图路径 = GainNode→GainNode(bus)→DynamicsCompressor→WaveShaper(outputGuard)→destination`, graph.paths?.[0], 'GainNode -> GainNode -> DynamicsCompressorNode -> WaveShaperNode -> AudioDestinationNode');
      r.ok(`${label} 路由 source 类型=stream、未断开、所属 context=running`, graph.kind === 'stream' && graph.sourceDisconnected === false && graph.contextState === 'running', JSON.stringify({ kind: graph.kind, disconnected: graph.sourceDisconnected, state: graph.contextState }));
    }
    r.equal('2 个真实 DOM 锚点均 muted=true、volume=1、paused=false、已连接、无 loop', JSON.stringify(first.anchors.map(a => [a.muted, a.volume, a.paused, a.connected, a.readyState >= 2, a.loop])), JSON.stringify([[true, 1, false, true, true, false], [true, 1, false, true, true, false]]));

    // ---- Playback progress: anchor currentTime advances ----
    const t0 = await callPageFn(page, () => [__qa.anchorState('qa-voice', 'mic'), __qa.anchorState('qa-share', 'sound')]);
    await delay(500);
    const t1 = await callPageFn(page, () => [__qa.anchorState('qa-voice', 'mic'), __qa.anchorState('qa-share', 'sound')]);
    r.ok('语音锚点播放时间前进（>0.25s/0.5s）', t1[0].currentTime - t0[0].currentTime > 0.25, `${t0[0].currentTime.toFixed(2)}→${t1[0].currentTime.toFixed(2)}`);
    r.ok('共享声音锚点播放时间前进（>0.25s/0.5s）', t1[1].currentTime - t0[1].currentTime > 0.25, `${t0[1].currentTime.toFixed(2)}→${t1[1].currentTime.toFixed(2)}`);

    // ---- Real signal at the route gain: default 100% audible through WebAudio ----
    const taps = await callPageFn(page, tapIds => tapIds.map(id => __qa.tapTrack(id)), ids);
    r.ok('成功给真实路由 GainNode 挂 Analyser 探针（2/2，sourceKind=stream）', taps.every(t => t.ok && t.sourceKind === 'stream'), JSON.stringify(taps));
    await delay(250);
    const baseline = await callPageFn(page, tapIds => __qa.measureTracks(tapIds, 400), ids);
    r.evidence('baseline', { taps, rms: baseline });
    r.above('默认 100% 语音路由真实 RMS > 0.02（合成音轨 amp 0.05 → 期望 ≈0.0354）', baseline[0].rms, 0.02, `rms=${baseline[0].rms}`);
    r.above('默认 100% 共享声音路由真实 RMS > 0.02', baseline[1].rms, 0.02, `rms=${baseline[1].rms}`);
    r.ok('100% 时路由 GainNode 实际值≈1（真实 AudioParam）', Math.abs(baseline[0].gainValue - 1) < 0.02 && Math.abs(baseline[1].gainValue - 1) < 0.02, JSON.stringify(baseline.map(x => x.gainValue)));
    r.ok('两条路由同时播放（同时采样都能读到真实信号）', baseline[0].rms > 0.02 && baseline[1].rms > 0.02);

    // ---- Open real fake microphone: remote playback must not be interrupted ----
    await callPageFn(page, () => { document.getElementById('mic').click(); return true; });
    await ctx.waitForPage(page, () => !!(tracks.mic && processors.get(tracks.mic)), { timeoutMs: 12000, label: 'microphone processors ready' });
    await delay(1900); // covers resumeRemotePlayback retries at 350ms / 1200ms
    const duringMic = await callPageFn(page, async routeIds => {
      const d = audioDiagnostics(), a = __qa.snapshot(), p = processors.get(tracks.mic);
      const before = __qa.anchorState('qa-voice', 'mic');
      const rms = await __qa.measureTracks(routeIds, 400);
      const after = __qa.anchorState('qa-voice', 'mic');
      return {
        mic: { trackId: tracks.mic?.id, readyState: tracks.mic?.readyState, processorCount: processors.size, filterType: p?.filter?.type, highpass: p?.filter?.frequency?.value, hasGate: !!p?.gate, selfAudios: document.querySelectorAll('#audios audio').length },
        diag: {
          activeRoutes: d.activeRoutes, sourcesCreated: d.sourcesCreated, sourcesReleased: d.sourcesReleased, routesCreated: d.routesCreated,
          activeElements: d.activeElements, outputState: d.output.state, summary: d.summary.reason, unlockRequired: d.unlockRequired,
          unlockVisible: d.unlockVisible, playFailures: d.routes.reduce((sum, x) => sum + (x.playFailures || 0), 0),
          playBlocked: d.routes.some(x => x.playBlocked), routes: d.routes.map(x => ({ peerId: x.peerId, kind: x.kind, reason: x.reason, anchorPaused: x.anchorPaused, anchorMuted: x.anchorMuted, currentTime: x.currentTime, targetGain: x.targetGain, gainNodeValue: x.gainNodeValue })),
        },
        rms, before, after, playCalls: a.playCalls.length, errors: a.errors,
      };
    }, ids);
    r.evidence('openMic', duringMic);
    r.ok('真实 fake 麦克风已开麦（processor 就绪、highpass 65Hz、AudioWorklet gate 存在）', duringMic.mic.trackId && duringMic.mic.readyState === 'live' && duringMic.mic.filterType === 'highpass' && Math.abs(duringMic.mic.highpass - 65) < 0.5 && duringMic.mic.hasGate === true, JSON.stringify(duringMic.mic));
    r.ok('开麦不产生远端路由/锚点变化：activeRoutes=2、sourcesCreated=2、sourcesReleased=0、routesCreated=2、锚点仍 2', duringMic.diag.activeRoutes === 2 && duringMic.diag.sourcesCreated === 2 && duringMic.diag.sourcesReleased === 0 && duringMic.diag.routesCreated === 2 && duringMic.diag.activeElements === 2, JSON.stringify(duringMic.diag));
    r.ok('开麦后远端语音与共享声音锚点仍播放（paused=false、currentTime 前进）', duringMic.before.paused === false && duringMic.after.paused === false && duringMic.after.currentTime > duringMic.before.currentTime + 0.2, `${duringMic.before.currentTime.toFixed(2)}→${duringMic.after.currentTime.toFixed(2)}`);
    r.above('开麦后语音真实 RMS 仍 > 0.02（未中断）', duringMic.rms[0].rms, 0.02, `rms=${duringMic.rms[0].rms}`);
    r.above('开麦后共享声音真实 RMS 仍 > 0.02（未中断）', duringMic.rms[1].rms, 0.02, `rms=${duringMic.rms[1].rms}`);
    r.ok('开麦触发 resumeRemotePlayback（play 调用次数增加）且无 play 失败/阻塞', duringMic.playCalls > first.audit.playCalls && duringMic.diag.playFailures === 0 && duringMic.diag.playBlocked === false, `playCalls ${first.audit.playCalls}→${duringMic.playCalls}`);
    r.ok('开麦后总体结论=ok、无需解锁、输出仍 running、无未捕获错误', duringMic.diag.summary === 'ok' && duringMic.diag.unlockRequired === false && duringMic.diag.unlockVisible === false && duringMic.diag.outputState === 'running' && (duringMic.errors || []).length === 0, JSON.stringify({ summary: duringMic.diag.summary, errors: duringMic.errors }));
    r.equal('开麦不自建远端锚点（#audios audio 仍=2）', duringMic.diag.activeElements, 2);
    await callPageFn(page, () => { document.getElementById('mic').click(); return true; });
    await ctx.waitForPage(page, () => !tracks.mic, { timeoutMs: 8000, label: 'microphone stopped' });

    // ---- Muted anchor pause self-heal + explicit resumeRemotePlayback ----
    const heal = await callPageFn(page, async routeIds => {
      const a = peers.get('qa-voice').audios.mic;
      const playBefore = __qa.snapshot().playCalls.length;
      const tBefore = a.currentTime;
      a.pause();
      const justPaused = a.paused;
      await __qa.sleep(750);
      const auto = {
        paused: a.paused, currentTime: a.currentTime, playCalls: __qa.snapshot().playCalls.length,
        diag: (() => {
          const d = audioDiagnostics(); const rt = d.routes.find(x => x.peerId === 'qa-voice');
          return { reason: rt?.reason, reasons: rt?.reasons, anchorPaused: rt?.anchorPaused, anchorMuted: rt?.anchorMuted, playSuccesses: rt?.playSuccesses, pauseEvents: rt?.elementEvents?.pause };
        })(),
      };
      const rms1 = await __qa.measureTracks(routeIds, 350);
      a.pause();
      await __qa.sleep(20);
      const attempted = resumeRemotePlayback();
      await __qa.sleep(350);
      const explicit = { attempted, paused: a.paused, currentTime: a.currentTime, playCalls: __qa.snapshot().playCalls.length };
      const rms2 = await __qa.measureTracks(routeIds, 350);
      const d = audioDiagnostics();
      return {
        justPaused, playBefore, tBefore, auto, explicit, rms1, rms2,
        final: { summary: d.summary.reason, voiceReason: d.routes.find(x => x.peerId === 'qa-voice')?.reason, anchorPaused: d.routes.find(x => x.peerId === 'qa-voice')?.anchorPaused, errors: __qa.snapshot().errors },
      };
    }, ids);
    r.evidence('anchorSelfHeal', heal);
    r.ok('人为 pause 锚点后确实处于 paused=true', heal.justPaused === true);
    r.ok('muted 锚点暂停后自动自愈：~750ms 内恢复 paused=false、currentTime 前进、play 调用增加', heal.auto.paused === false && heal.auto.currentTime > heal.tBefore && heal.auto.playCalls > heal.playBefore, JSON.stringify({ paused: heal.auto.paused, playBefore: heal.playBefore, playCalls: heal.auto.playCalls, tBefore: heal.tBefore, t: heal.auto.currentTime }));
    r.ok('自愈后诊断：voice reason=ok、anchorPaused=false、anchorMuted=true（设计静音不算用户静音）', heal.auto.diag.reason === 'ok' && heal.auto.diag.anchorPaused === false && heal.auto.diag.anchorMuted === true && (heal.auto.diag.reasons || []).includes('ok'), JSON.stringify(heal.auto.diag));
    r.above('自愈后两条路由 RMS 仍 > 0.02', heal.rms1[0].rms, 0.02, `voice=${heal.rms1[0].rms}, sound=${heal.rms1[1].rms}`);
    r.above('自愈后共享声音 RMS 仍 > 0.02', heal.rms1[1].rms, 0.02);
    r.equal('显式 resumeRemotePlayback() 返回尝试恢复的锚点数=2', heal.explicit.attempted, 2);
    r.ok('显式 resumeRemotePlayback() 后锚点 paused=false、RMS > 0.02、最终结论 ok、无未捕获错误', heal.explicit.paused === false && heal.rms2[0].rms > 0.02 && heal.rms2[1].rms > 0.02 && heal.final.summary === 'ok' && heal.final.voiceReason === 'ok' && (heal.final.errors || []).length === 0, JSON.stringify(heal.final));

    r.note('“远端音频”全部为页面内合成的 WebAudio 音轨（oscillator→MediaStreamDestination）；真实音源/真实 SFU 不在此组范围。');
    r.note('本组用 AnalyserNode 直接接在真实路由 GainNode 上测量信号（默认 100% 时 G=1，实际出声），排除了只检查 currentTime/节点存在却无声的假阳性。');
  },
};
