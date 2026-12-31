// 3) 30 synthetic remote members, batch/individual removal, multi-round no-growth,
// real source/gain/DOM release + Garbage-Collection heap checks.
// outputCtx semantics (confirmed with lead): the app closes the shared outputCtx on
// leave/pagehide; while still in the room after the last remote route is released,
// all route nodes are released but the shared outputCtx may stay open.
export default {
  id: 'lifecycle',
  title: '30 个合成成员同时播放；批量/逐个 removePerson 后路由/Source/Gain/DOM 归零；5 轮 150 路由无增长、GC 后堆对象归零、leave 关闭输出/输入 AudioContext',
  tags: [
    '真实 Chrome 中执行（真实 app.js 路由、真实 WebAudio 节点、真实 DOM、CDP HeapProfiler/queryObjects 堆计数）',
    '合成音频（30 条 oscillator→MediaStreamDestination 远端音轨/轮）',
    '页面内 receive/attach/removePerson/leave + 清除 15s 媒体 watchdog（无 SFU）；无故障注入',
  ],
  async run(ctx) {
    const { recorder: r, callPageFn, delay } = ctx;
    const page = await ctx.openAppPage({ join: true });
    const ROUNDS = 5, PER_ROUND = 30;

    const addRound = async (round, count) => {
      const created = [];
      for (let i = 0; i < count; i++) {
        const id = `qa-r${round}-p${i}`;
        receive({ t: 'peer', info: { id, avatar: i % 6, name: `QA${round}-${i}`, ch: 0, mic: true, screen: false, sound: false, ptt: false, deaf: false } });
        const tone = await __qa.makeTone({ freq: 300 + (i % 20) * 17, amp: 0.02, tag: id });
        attach(peers.get(id), 'mic', __qa.trackOf(tone.id));
        created.push({ peerId: id, toneId: tone.id, trackId: tone.trackId });
      }
      const start = performance.now();
      while (performance.now() - start < 12000) {
        const d = audioDiagnostics();
        if (d.activeRoutes === count && d.activeElements === count && d.output.state === 'running' && d.routes.every(x => x.anchorPaused === false && x.currentTime > 0.15)) break;
        await __qa.sleep(80);
      }
      return created;
    };

    const snapshot = () => {
      const d = audioDiagnostics(), s = audioRouteStats(), a = __qa.snapshot();
      const anchors = __qa.audioElements();
      return {
        diag: {
          activeRoutes: d.activeRoutes, activeElements: d.activeElements, anchorElements: d.anchorElements,
          streamSources: d.streamSources, mediaElementSources: d.mediaElementSources, activeMediaElementSources: d.activeMediaElementSources,
          gains: d.gains, sourcesCreated: d.sourcesCreated, sourcesReleased: d.sourcesReleased,
          routesCreated: d.routesCreated, routesReleased: d.routesReleased, elementsCreated: d.elementsCreated, elementsReleased: d.elementsReleased,
          output: {
            state: d.output.state, exists: d.output.exists, latencyHint: d.output.latencyHint,
            createCount: d.output.createCount, closeCount: d.output.closeCount, busExists: d.output.bus?.exists,
          },
          summary: d.summary.reason, unlockRequired: d.unlockRequired,
          recentRoutes: d.recentRoutes.length, recentEndReasons: [...new Set(d.recentRoutes.map(x => x.endReason || x.reason))],
          debugOutputCtxNull: window.soundIsleAudioDebug.outputCtx === null,
          roomHidden: document.getElementById('room').hidden, domAudios: document.querySelectorAll('#audios audio').length, peers: peers.size,
        },
        stats: {
          activeRoutes: s.activeRoutes, streamSources: s.streamSources, mediaElementSources: s.mediaElementSources,
          gains: s.gains, audioElements: s.audioElements, sourcesCreated: s.sourcesCreated, sourcesReleased: s.sourcesReleased, routesCreated: s.routesCreated, routesReleased: s.routesReleased,
        },
        audit: {
          counts: a.counts,
          appSourcesCreated: a.appSourcesCreated, appSourcesReleased: a.appSourcesDisconnected, appSourcesAlive: a.appSourcesAlive,
          appGainsCreated: a.appGainsCreated, appGainsDisconnected: a.appGainsDisconnected, appGainsAlive: a.appGainsAlive,
          appDestinationsCreated: a.appDestinationsCreated, appContextsAlive: a.appContextsAlive,
          routeSources: a.sourceDetails.filter(x => x.hasRouteGain).length,
          routeSourcesActive: a.sourceDetails.filter(x => x.hasRouteGain && !x.disconnected).length,
          routeSourcesDisconnected: a.sourceDetails.filter(x => x.hasRouteGain && x.disconnected).length,
          meterSources: a.sourceDetails.filter(x => !x.hasRouteGain).length,
          ctxCloseEvents: a.ctxEvents.filter(e => e.op === 'close').length,
          ctxEvents: a.ctxEvents.slice(-5), errors: a.errors,
        },
        anchors: anchors.map(x => ({ paused: x.paused, muted: x.muted, volume: x.volume, currentTime: x.currentTime, readyState: x.readyState, connected: x.connected, trackCount: x.trackIds.length })),
        routeReasons: d.routes.map(x => ({ reason: x.reason, anchorMuted: x.anchorMuted, anchorPaused: x.anchorPaused, volume: x.volume, targetGain: x.targetGain, gainNodeValue: x.gainNodeValue, sourceKind: x.sourceKind, chain: x.chain })),
      };
    };

    const leaveAndWait = async () => {
      document.getElementById('leave').click();
      const start = performance.now();
      while (performance.now() - start < 8000) {
        if (!room && audioDiagnostics().activeRoutes === 0 && audioDiagnostics().output.state === 'closed') break;
        await __qa.sleep(60);
      }
      await __qa.sleep(180);
      return true;
    };

    // ===================== ROUND 1 (detailed) =====================
    const round1 = await callPageFn(page, addRound, 1, PER_ROUND);
    await ctx.waitForPage(page, () => {
      const d = audioDiagnostics();
      return d.activeRoutes === 30 && d.activeElements === 30 && d.output.state === 'running' && d.routes.every(x => x.anchorPaused === false && x.currentTime > 0.15);
    }, { timeoutMs: 15000, label: '30 synthetic members playing' });
    const r1 = await callPageFn(page, snapshot);
    r.evidence('round1Playing', r1);
    r.equal('30 个合成远端成员同时活跃（activeRoutes）', r1.diag.activeRoutes, 30);
    r.equal('30 个 DOM 解码锚点（activeElements=30, #audios audio=30）', `${r1.diag.activeElements}/${r1.diag.domAudios}`, '30/30');
    r.equal('30 条 StreamSource、0 个 MediaElementSource、30 个路由 Gain', `${r1.diag.streamSources}/${r1.diag.mediaElementSources}/${r1.diag.gains}`, '30/0/30');
    r.equal('audioRouteStats 与 diagnostics 一致（activeRoutes/streamSources/gains/audioElements）', [r1.stats.activeRoutes, r1.stats.streamSources, r1.stats.gains, r1.stats.audioElements].join(','), '30,30,30,30');
    r.ok('30 条路由全部 ok：锚点 muted=true、音量=1、paused=false、targetGain=1、GainNode≈1、sourceKind=StreamSource', r1.routeReasons.length === 30 && r1.routeReasons.every(x => x.reason === 'ok' && x.anchorMuted === true && x.anchorPaused === false && x.volume === 1 && x.targetGain === 1 && Math.abs(x.gainNodeValue - 1) < 0.05 && x.sourceKind === 'MediaStreamAudioSourceNode' && x.chain?.streamSource === true && x.chain?.mediaElementSource === false), JSON.stringify(r1.routeReasons.slice(0, 2)));
    r.ok('30 个锚点全部 muted=true、volume=1、paused=false、readyState>=2、connected=true、各 1 条 track', r1.anchors.length === 30 && r1.anchors.every(a => a.muted === true && a.volume === 1 && a.paused === false && a.readyState >= 2 && a.connected === true && a.trackCount === 1), JSON.stringify({ count: r1.anchors.length, sample: r1.anchors[0] }));
    r.equal('总体结论=ok，无需解锁', `${r1.diag.summary}/${r1.diag.unlockRequired}`, 'ok/false');
    r.ok('输出上下文 running、latencyHint=interactive、createCount=1、bus 存在', r1.diag.output.state === 'running' && r1.diag.output.latencyHint === 'interactive' && r1.diag.output.createCount === 1 && r1.diag.output.busExists === true, JSON.stringify(r1.diag.output));
    r.equal('30 成员时原型观测：route Source=30、活跃=30、全部连接 Gain', `${r1.audit.routeSources}/${r1.audit.routeSourcesActive}/${r1.audit.appGainsAlive}`, '30/30/31');
    r.equal('30 成员时应用自报 sourcesCreated/elementsCreated/routesCreated=30；released=0', `${r1.diag.sourcesCreated}/${r1.diag.elementsCreated}/${r1.diag.routesCreated}/${r1.diag.sourcesReleased}/${r1.diag.elementsReleased}/${r1.diag.routesReleased}`, '30/30/30/0/0/0');
    r.equal('30 成员时原型观测：App MediaStreamSource 总数=30（仅路由），无额外语音电平 Source', `${r1.audit.appSourcesCreated}/${r1.audit.meterSources}`, '30/0');
    r.equal('30 成员时未创建任何 MediaStreamDestination（远端路径 app-created=0）', r1.audit.appDestinationsCreated, 0);

    // Playback progress of all 30 anchors
    const progress = await callPageFn(page, async () => {
      const before = [...document.querySelectorAll('#audios audio')].map(a => a.currentTime);
      await __qa.sleep(430);
      const after = [...document.querySelectorAll('#audios audio')].map(a => a.currentTime);
      return before.map((t, i) => +(after[i] - t).toFixed(3));
    });
    r.ok('30 个锚点 currentTime 全部前进（每个 >0.15s / 0.43s）', progress.length === 30 && progress.every(d => d > 0.15), `min=${Math.min(...progress)}, max=${Math.max(...progress)}`);

    // Signal check on first / middle / last members
    const sampleIds = [round1[0].trackId, round1[14].trackId, round1[29].trackId];
    const sample = await callPageFn(page, async ids => {
      const taps = ids.map(id => __qa.tapTrack(id));
      const rms = await __qa.measureTracks(ids, 320);
      __qa.releaseAllTaps();
      return { taps, rms };
    }, sampleIds);
    r.ok('抽样 3 个成员（首/中/末）路由 Gain 后真实 RMS 均 > 0.005（合成音轨 amp 0.02 → ≈0.0141）', sample.taps.every(t => t.ok) && sample.rms.every(x => x.rms > 0.005), JSON.stringify(sample.rms.map(x => +x.rms.toFixed(4))));

    // ---- Round 1: batch removal via leave() ----
    await callPageFn(page, leaveAndWait);
    const r1After = await callPageFn(page, snapshot);
    r.evidence('round1AfterBatchLeave', r1After);
    r.equal('批量移除（leave）后：activeRoutes=0、DOM 锚点=0、streamSources=0、gains=0', `${r1After.diag.activeRoutes}/${r1After.diag.activeElements}/${r1After.diag.streamSources}/${r1After.diag.gains}`, '0/0/0/0');
    r.equal('批量移除后应用计数归零：sources/elements/routes Created=Released=30', `${r1After.diag.sourcesCreated}/${r1After.diag.sourcesReleased}/${r1After.diag.elementsCreated}/${r1After.diag.elementsReleased}/${r1After.diag.routesCreated}/${r1After.diag.routesReleased}`, '30/30/30/30/30/30');
    r.ok('批量移除后输出 AudioContext 关闭：state=closed、closeCount=1、bus 不存在、debug.outputCtx=null', r1After.diag.output.state === 'closed' && r1After.diag.output.closeCount === 1 && r1After.diag.output.busExists === false && r1After.diag.debugOutputCtxNull === true, JSON.stringify(r1After.diag.output));
    r.equal('批量移除后：room 已离开、DOM audio=0、peers=0、summary=idle', `${r1After.diag.roomHidden}/${r1After.diag.domAudios}/${r1After.diag.peers}/${r1After.diag.summary}`, 'true/0/0/idle');
    r.equal('批量移除后原型观测：route Source 30 个全部 disconnected、活跃=0', `${r1After.audit.routeSourcesDisconnected}/${r1After.audit.routeSourcesActive}`, '30/0');
    r.equal('批量移除后：应用创建的 Source 30（仅 30 条路由；电平表不新建 Source）全部 disconnect', `${r1After.audit.appSourcesReleased}/${r1After.audit.appSourcesCreated}/${r1After.audit.meterSources}`, '30/30/0');
    r.equal('批量移除后：应用创建的 Gain 31（30 路由+1 总线）全部 disconnect', `${r1After.audit.appGainsDisconnected}/${r1After.audit.appGainsCreated}`, '31/31');
    r.ok('批量移除后无仍在 running 的应用 AudioContext（输出+输入均关闭）', r1After.audit.appContextsAlive.filter(s => s !== 'closed').length === 0, JSON.stringify(r1After.audit.appContextsAlive));
    r.ok('音频路由历史最多 12 条（30 次释放不无限增长）', r1After.diag.recentRoutes <= 12, `recentRoutes=${r1After.diag.recentRoutes}`);
    r.ok('release 历史 endReason=leave（批量离开）', r1After.diag.recentEndReasons.includes('leave'), JSON.stringify(r1After.diag.recentEndReasons));

    // GC + heap check after round 1
    await callPageFn(page, () => { __qa.stopAllTones(); __qa.releaseAllTaps(); return true; });
    await delay(250);
    await page.collectGarbage();
    await delay(250);
    const heap1 = {
      mediaStreamAudioSourceNodes: await page.countLiveObjects('MediaStreamAudioSourceNode.prototype'),
      mediaElementAudioSourceNodes: await page.countLiveObjects('MediaElementAudioSourceNode.prototype'),
      appGainNodes: await page.countLiveObjects('GainNode.prototype', { filterExpression: '!window.__audit.ownNodes.has(n)' }),
      appAudioContexts: await page.countLiveObjects('AudioContext.prototype', { filterExpression: '!window.__audit.ownContexts.has(n)' }),
    };
    const afterGc1 = await callPageFn(page, () => { const a = __qa.snapshot(); return { appSourcesAlive: a.appSourcesAlive, appGainsAlive: a.appGainsAlive, appContextsAlive: a.appContextsAlive, sourceDetailsAlive: a.sourceDetails.filter(s => s.alive).length }; });
    r.evidence('round1HeapAfterGc', { heap: heap1, audit: afterGc1 });
    r.equal('GC 后 MediaStreamAudioSourceNode 存活=0（路由 Source 全部回收，电平表未新建 Source）', heap1.mediaStreamAudioSourceNodes, 0, JSON.stringify(afterGc1));
    r.equal('GC 后 MediaElementAudioSourceNode 存活=0（应用从未创建）', heap1.mediaElementAudioSourceNodes, 0);
    r.equal('GC 后应用 GainNode 存活=0（30 路由 Gain + 总线均已回收）', heap1.appGainNodes, 0);
    r.equal('GC 后应用 AudioContext 存活=0（输出与输入均已关闭并回收）', heap1.appAudioContexts, 0, JSON.stringify({ audit: afterGc1, heap: heap1.appAudioContexts }));
    r.ok('GC 后 WeakRef/audit 视图：应用 Source/Gain 存活=0、非 closed 上下文=0', afterGc1.appSourcesAlive === 0 && afterGc1.appGainsAlive === 0 && afterGc1.appContextsAlive.filter(s => s !== 'closed').length === 0, JSON.stringify(afterGc1));

    // ===================== ROUNDS 2-4 (batch) =====================
    const roundSummaries = [{ round: 1, mode: 'batch', playing: { activeRoutes: r1.diag.activeRoutes, domAudios: r1.diag.domAudios, sourcesCreated: r1.diag.sourcesCreated }, after: { activeRoutes: r1After.diag.activeRoutes, domAudios: r1After.diag.domAudios, sourcesCreated: r1After.diag.sourcesCreated, sourcesReleased: r1After.diag.sourcesReleased, outputState: r1After.diag.output.state, outputCreateCount: r1After.diag.output.createCount, outputCloseCount: r1After.diag.output.closeCount, appSourcesCreated: r1After.audit.appSourcesCreated, appSourcesDisconnected: r1After.audit.appSourcesReleased, appGainsCreated: r1After.audit.appGainsCreated, appGainsDisconnected: r1After.audit.appGainsDisconnected, nonClosedContexts: r1After.audit.appContextsAlive.filter(s => s !== 'closed').length, heapMediaStreamSources: heap1.mediaStreamAudioSourceNodes, heapAppGains: heap1.appGainNodes, heapAppContexts: heap1.appAudioContexts } }];
    for (let round = 2; round <= 4; round++) {
      await ctx.joinRoom(page);
      await callPageFn(page, addRound, round, PER_ROUND);
      await ctx.waitForPage(page, () => {
        const d = audioDiagnostics();
        return d.activeRoutes === 30 && d.activeElements === 30 && d.output.state === 'running' && d.routes.every(x => x.anchorPaused === false && x.currentTime > 0.15);
      }, { timeoutMs: 15000, label: `round ${round}: 30 members playing` });
      const playing = await callPageFn(page, snapshot);
      await callPageFn(page, leaveAndWait);
      const after = await callPageFn(page, snapshot);
      await callPageFn(page, () => { __qa.stopAllTones(); __qa.releaseAllTaps(); return true; });
      roundSummaries.push({
        round, mode: 'batch',
        playing: { activeRoutes: playing.diag.activeRoutes, domAudios: playing.diag.domAudios, sourcesCreated: playing.diag.sourcesCreated, outputCreateCount: playing.diag.output.createCount },
        after: { activeRoutes: after.diag.activeRoutes, domAudios: after.diag.domAudios, sourcesCreated: after.diag.sourcesCreated, sourcesReleased: after.diag.sourcesReleased, outputState: after.diag.output.state, outputCreateCount: after.diag.output.createCount, outputCloseCount: after.diag.output.closeCount, appSourcesCreated: after.audit.appSourcesCreated, appSourcesDisconnected: after.audit.appSourcesReleased, appGainsCreated: after.audit.appGainsCreated, appGainsDisconnected: after.audit.appGainsDisconnected, nonClosedContexts: after.audit.appContextsAlive.filter(s => s !== 'closed').length },
      });
      r.equal(`第 ${round} 轮 30 人播放：activeRoutes=30、DOM=30、sourcesCreated=${30 * round}、output.createCount=${round}`, `${playing.diag.activeRoutes}/${playing.diag.domAudios}/${playing.diag.sourcesCreated}/${playing.diag.output.createCount}`, `30/30/${30 * round}/${round}`);
      r.equal(`第 ${round} 轮离开后归零：activeRoutes=0、DOM=0、streamSources=0、gains=0；Created/Released=${30 * round}`, `${after.diag.activeRoutes}/${after.diag.domAudios}/${after.diag.streamSources}/${after.diag.gains}/${after.diag.sourcesCreated}/${after.diag.sourcesReleased}`, `0/0/0/0/${30 * round}/${30 * round}`);
      r.equal(`第 ${round} 轮离开后输出关闭：state=closed、createCount/closeCount=${round}/${round}、debug.outputCtx=null`, `${after.diag.output.state}/${after.diag.output.createCount}/${after.diag.output.closeCount}/${after.diag.debugOutputCtxNull}`, `closed/${round}/${round}/true`);
      r.ok(`第 ${round} 轮离开后：原型观测 Source=${30 * round}（仅路由）全部 disconnect、Gain=${31 * round} 全部 disconnect、无非 closed 应用上下文`,
        after.audit.appSourcesReleased === 30 * round && after.audit.appSourcesCreated === 30 * round && after.audit.meterSources === 0 && after.audit.appGainsDisconnected === 31 * round && after.audit.appGainsCreated === 31 * round && after.audit.appContextsAlive.filter(s => s !== 'closed').length === 0,
        JSON.stringify({ src: `${after.audit.appSourcesReleased}/${after.audit.appSourcesCreated}`, gain: `${after.audit.appGainsDisconnected}/${after.audit.appGainsCreated}`, ctx: after.audit.appContextsAlive }));
    }

    // ===================== ROUND 5: individual removePerson =====================
    await ctx.joinRoom(page);
    const round5 = await callPageFn(page, addRound, 5, PER_ROUND);
    await ctx.waitForPage(page, () => {
      const d = audioDiagnostics();
      return d.activeRoutes === 30 && d.activeElements === 30 && d.output.state === 'running' && d.routes.every(x => x.anchorPaused === false && x.currentTime > 0.15);
    }, { timeoutMs: 15000, label: 'round 5: 30 members playing' });
    const playing5 = await callPageFn(page, snapshot);
    r.equal('第 5 轮 30 人播放：sourcesCreated=150、output.createCount=5、output.closeCount=4', `${playing5.diag.sourcesCreated}/${playing5.diag.output.createCount}/${playing5.diag.output.closeCount}`, '150/5/4');

    // remove first 10 individually
    const partial = await callPageFn(page, async () => {
      for (let i = 0; i < 10; i++) removePerson(peers.get(`qa-r5-p${i}`));
      const start = performance.now();
      while (performance.now() - start < 6000) {
        if (audioDiagnostics().activeRoutes === 20 && document.querySelectorAll('#audios audio').length === 20) break;
        await __qa.sleep(60);
      }
      await __qa.sleep(150);
      return true;
    });
    const mid = await callPageFn(page, snapshot);
    r.evidence('round5Partial', { activeRoutes: mid.diag.activeRoutes, activeElements: mid.diag.activeElements, streamSources: mid.diag.streamSources, gains: mid.diag.gains, sourcesCreated: mid.diag.sourcesCreated, sourcesReleased: mid.diag.sourcesReleased, routesReleased: mid.diag.routesReleased, elementsReleased: mid.diag.elementsReleased, output: mid.diag.output, audit: mid.audit, routeReasons: mid.routeReasons });
    r.equal('逐个 removePerson 10 人后：activeRoutes=20、DOM=20、streamSources=20、gains=20', `${mid.diag.activeRoutes}/${mid.diag.activeElements}/${mid.diag.streamSources}/${mid.diag.gains}`, '20/20/20/20');
    r.equal('逐个移除 10 人后累计计数：sourcesCreated 150 / sourcesReleased 130、elementsReleased 130、routesReleased 130', `${mid.diag.sourcesCreated}/${mid.diag.sourcesReleased}/${mid.diag.elementsReleased}/${mid.diag.routesReleased}`, '150/130/130/130');
    r.ok('逐个移除 10 人后剩余 20 条路由仍 ok，未影响其他成员', mid.routeReasons.length === 20 && mid.routeReasons.every(x => x.reason === 'ok' && x.anchorPaused === false), JSON.stringify({ n: mid.routeReasons.length, reasons: [...new Set(mid.routeReasons.map(x => x.reason))] }));
    r.ok('房间内仍有 20 条路由时输出上下文保持 running（不提前关闭）', mid.diag.output.state === 'running' && mid.diag.output.createCount === 5 && mid.diag.output.closeCount === 4, JSON.stringify(mid.diag.output));
    r.equal('逐个移除 10 人后原型观测：route Source 共 150、已 disconnect 130、活跃 20', `${mid.audit.routeSources}/${mid.audit.routeSourcesDisconnected}/${mid.audit.routeSourcesActive}`, '150/130/20');
    r.ok('逐个移除 10 人后：Gain 155 创建 / 134 已 disconnect（150 路由 Gain 中 130 释放 + 4 个旧总线）；当前 20 路由+总线仍活', mid.audit.appGainsCreated === 155 && mid.audit.appGainsDisconnected === 134, JSON.stringify({ created: mid.audit.appGainsCreated, disconnected: mid.audit.appGainsDisconnected, alive: mid.audit.appGainsAlive }));

    // remove remaining 20 individually while still in the room
    await callPageFn(page, async () => {
      for (let i = 10; i < 30; i++) removePerson(peers.get(`qa-r5-p${i}`));
      const start = performance.now();
      while (performance.now() - start < 6000) {
        if (audioDiagnostics().activeRoutes === 0 && document.querySelectorAll('#audios audio').length === 0) break;
        await __qa.sleep(60);
      }
      await __qa.sleep(150);
      return true;
    });
    const empty = await callPageFn(page, snapshot);
    r.evidence('round5AllRemovedInRoom', { diag: empty.diag, audit: empty.audit });
    r.equal('逐个移除全部 30 人后（仍在房间）：activeRoutes=0、DOM=0、streamSources=0、gains=0', `${empty.diag.activeRoutes}/${empty.diag.activeElements}/${empty.diag.streamSources}/${empty.diag.gains}`, '0/0/0/0');
    r.equal('逐个移除全部后计数：Created=Released=150（sources/routes/elements）', `${empty.diag.sourcesCreated}/${empty.diag.sourcesReleased}/${empty.diag.routesCreated}/${empty.diag.routesReleased}/${empty.diag.elementsCreated}/${empty.diag.elementsReleased}`, '150/150/150/150/150/150');
    r.equal('全部逐个移除后：总体结论=idle、DOM audio=0、peers 仅剩自己=1、room 仍在', `${empty.diag.summary}/${empty.diag.domAudios}/${empty.diag.peers}/${empty.diag.roomHidden}`, 'idle/0/1/false');
    r.ok('房间内最后一个远端退出后：共享输出上下文可保留 running（与 lead 确认的语义一致），closeCount 仍=4', empty.diag.output.state === 'running' && empty.diag.output.closeCount === 4 && empty.diag.output.createCount === 5 && empty.diag.debugOutputCtxNull === false, JSON.stringify(empty.diag.output));
    r.equal('全部逐个移除后原型观测：route Source 150 全部 disconnect、活跃=0', `${empty.audit.routeSourcesDisconnected}/${empty.audit.routeSourcesActive}`, '150/0');
    r.equal('全部逐个移除后：应用创建的 Source 150（仅路由）全部 disconnect；电平表 Source=0；Gain 154/155 disconnect（仅当前总线保留）', `${empty.audit.appSourcesReleased}/${empty.audit.appSourcesCreated}/${empty.audit.meterSources}/${empty.audit.appGainsDisconnected}/${empty.audit.appGainsCreated}`, '150/150/0/154/155');
    r.equal('逐个移除全部后：无未捕获错误', (empty.audit.errors || []).length, 0);

    // leave() -> outputCtx closed (batch close semantics)
    await callPageFn(page, leaveAndWait);
    const finalAfter = await callPageFn(page, snapshot);
    await callPageFn(page, () => { __qa.stopAllTones(); __qa.releaseAllTaps(); return true; });
    // final GC + heap checks
    for (let i = 0; i < 4; i++) { await page.collectGarbage(); await delay(280); }
    const heapFinal = {
      mediaStreamAudioSourceNodes: await page.countLiveObjects('MediaStreamAudioSourceNode.prototype'),
      mediaElementAudioSourceNodes: await page.countLiveObjects('MediaElementAudioSourceNode.prototype'),
      appGainNodes: await page.countLiveObjects('GainNode.prototype', { filterExpression: '!window.__audit.ownNodes.has(n)' }),
      appAudioContexts: await page.countLiveObjects('AudioContext.prototype', { filterExpression: '!window.__audit.ownContexts.has(n)' }),
    };
    const afterGcFinal = await callPageFn(page, () => {
      const a = __qa.snapshot();
      return {
        appSourcesAlive: a.appSourcesAlive, appGainsAlive: a.appGainsAlive, appContextsAlive: a.appContextsAlive,
        sourceDetailsAlive: a.sourceDetails.filter(s => s.alive).length,
        aliveSources: a.sourceDetails.filter(s => s.alive).map(s => ({ hasRouteGain: s.hasRouteGain, kind: s.kind, trackIds: s.trackIds })),
        contexts: a.contexts,
        voiceMeters: typeof voiceMeters !== 'undefined' ? voiceMeters.size : null,
        processors: typeof processors !== 'undefined' ? processors.size : null,
        ctxIsNull: typeof ctx !== 'undefined' && ctx === null,
        outputCtxIsNull: window.soundIsleAudioDebug.outputCtx === null,
        toneCtxIsNull: __qa._toneCtx === null,
        pendingTaps: __qa._taps.size,
      };
    });
    r.evidence('finalAfterLeave', { diag: finalAfter.diag, audit: finalAfter.audit });
    r.evidence('finalHeapAfterGc', { heap: heapFinal, audit: afterGcFinal });
    r.equal('5 轮后 leave：输出关闭（closed）、createCount=closeCount=5、bus 不存在、debug.outputCtx=null', `${finalAfter.diag.output.state}/${finalAfter.diag.output.createCount}/${finalAfter.diag.output.closeCount}/${finalAfter.diag.output.busExists}/${finalAfter.diag.debugOutputCtxNull}`, 'closed/5/5/false/true');
    r.equal('5 轮后最终归零：activeRoutes/DOM/streamSources/gains=0', `${finalAfter.diag.activeRoutes}/${finalAfter.diag.activeElements}/${finalAfter.diag.streamSources}/${finalAfter.diag.gains}`, '0/0/0/0');
    r.ok('5 轮后：应用 Source 150（仅路由）全 disconnect、电平表 Source=0、Gain 155 全 disconnect、无非 closed 应用上下文', finalAfter.audit.appSourcesReleased === 150 && finalAfter.audit.appSourcesCreated === 150 && finalAfter.audit.meterSources === 0 && finalAfter.audit.appGainsDisconnected === 155 && finalAfter.audit.appGainsCreated === 155 && finalAfter.audit.appContextsAlive.filter(s => s !== 'closed').length === 0, JSON.stringify({ src: `${finalAfter.audit.appSourcesReleased}/${finalAfter.audit.appSourcesCreated}`, gain: `${finalAfter.audit.appGainsDisconnected}/${finalAfter.audit.appGainsCreated}`, ctx: finalAfter.audit.appContextsAlive }));
    r.equal('最终 GC 后 MediaStreamAudioSourceNode 存活=0', heapFinal.mediaStreamAudioSourceNodes, 0, JSON.stringify({ audit: afterGcFinal, round5Tracks: round5.slice(0, 2).map(x => x.trackId) }));
    r.equal('最终 GC 后 MediaElementAudioSourceNode 存活=0', heapFinal.mediaElementAudioSourceNodes, 0);
    r.equal('最终 GC 后应用 GainNode 存活=0', heapFinal.appGainNodes, 0);
    r.equal('最终 GC 后应用 AudioContext 存活=0', heapFinal.appAudioContexts, 0, JSON.stringify({ audit: afterGcFinal, heap: heapFinal.appAudioContexts }));
    r.ok('最终 GC 后 WeakRef 视图：Source/Gain 存活=0、非 closed 上下文=0', afterGcFinal.appSourcesAlive === 0 && afterGcFinal.appGainsAlive === 0 && afterGcFinal.appContextsAlive.filter(s => s !== 'closed').length === 0, JSON.stringify(afterGcFinal));

    // Linear no-growth summary across rounds
    const allAfter = roundSummaries.map(x => x.after);
    r.ok('多轮无增长：每轮离开后 activeRoutes/DOM=0，创建/释放均为 30/轮（30,60,90,120,150），无残留', allAfter.every((a, i) => a.activeRoutes === 0 && a.domAudios === 0 && a.sourcesCreated === 30 * (i + 1) && a.sourcesReleased === 30 * (i + 1) && a.outputState === 'closed') && finalAfter.diag.sourcesCreated === 150, JSON.stringify(allAfter.map(a => [a.sourcesCreated, a.sourcesReleased])));
    r.ok('多轮无增长：每轮应用 Source 30/轮（仅路由）全 disconnect、Gain 31/轮 全 disconnect、非 closed 上下文=0', roundSummaries.every((x, i) => x.after.appSourcesCreated === 30 * (i + 1) && x.after.appSourcesDisconnected === 30 * (i + 1) && x.after.appGainsCreated === 31 * (i + 1) && x.after.appGainsDisconnected === 31 * (i + 1) && x.after.nonClosedContexts === 0), JSON.stringify(roundSummaries.map(x => x.after)));
    r.equal('5 轮共 150 个远端路由加入/退出，无未捕获错误', (finalAfter.audit.errors || []).length, 0);
    r.evidence('rounds', roundSummaries.map(x => ({ round: x.round, mode: x.mode, playing: x.playing, after: x.after })));
    r.note('每轮 30 个成员为页面内合成音轨 + apply attach(p,"mic",track)；每轮 30 条音轨只有 30 个路由 Source（30 个路由 Gain + 共享总线 Gain），说话高亮复用同一路由 Source 上的 Analyser，不再为 SpeechMeter 另建 MediaStreamSource。v15-beta1 对照组：30 路由时 App Source=60（路由 30 + speechMeter 30）。');
    r.note('批量退出使用真实 #leave 按钮 → leave()（closeMedia + removePerson×30 + closeOutputAudio + closeInputAudio）；逐个退出使用真实 removePerson()。');
    r.note('GC 堆检查使用 CDP HeapProfiler.collectGarbage + Runtime.queryObjects(prototype) 统计存活 JS 包装对象；不计 QA 自己的合成音轨节点（WeakSet ownNodes 过滤）。');
    r.note('未验证：真实 SFU 推流 30 个远端轨道、真人 30 人；本组是 30 条合成轨道 + 真实客户端路由/释放逻辑。');
  },
};
