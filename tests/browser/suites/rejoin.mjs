// Regression: closeInputAudio() closes the input AudioContext on leave; the gate.js
// AudioWorklet module must be re-loaded on the NEXT input context after rejoin.
// Real Chrome + real fake microphone + real AudioWorklet.addModule/AudioWorkletNode.
export default {
  id: 'rejoin',
  title: '离开→重新加入→再次开麦（2 轮）：新输入 AudioContext 重新 addModule(/gate.js)，speech-gate AudioWorkletNode 成功创建、filter 65Hz、tracks.mic live、无 InvalidStateError、输入/输出 context 关闭',
  tags: [
    '真实 Chrome 中执行（真实 site/app.js、真实 fake 麦克风、真实 AudioWorklet.addModule/AudioWorkletNode、真实 #mic/#leave/#join 按钮）',
    '合成音频（一路合成共享声音音轨用于创建输出 AudioContext 与锚点）',
    '页面内 attachTone + 清除 15s 媒体 watchdog（无 SFU）；无故障注入',
  ],
  async run(ctx) {
    const { recorder: r, callPageFn } = ctx;
    const page = await ctx.openAppPage({ join: false });
    // Test isolation: another suite (defaults) may have persisted siNoise=0 / input values
    // in this shared Chrome profile. Reset the input settings and reload so the default
    // noise-on (65 Hz high-pass) state is used, independent of suite order.
    await callPageFn(page, () => { localStorage.removeItem('siNoise'); localStorage.removeItem('siVolumeV2'); localStorage.removeItem('siGate'); return true; });
    const reloaded = page.waitForEvent('Page.loadEventFired', { timeoutMs: 15000, label: 'rejoin isolated reload' });
    await page.send('Page.reload');
    await reloaded;
    await ctx.waitAppLoaded(page, { timeoutMs: 25000, join: false, audit: true });
    await ctx.joinRoom(page);

    const openMic = async label => {
      await callPageFn(page, () => {
        const t = document.getElementById('toast'); t.hidden = true; t.textContent = '';
        document.getElementById('mic').click();
        return true;
      });
      let ok = false;
      try {
        await ctx.waitForPage(page, () => {
          const t = tracks.mic, p = t && processors.get(t);
          return !!(t && t.readyState === 'live' && p && p.gate && p.gate instanceof AudioWorkletNode && p.filter);
        }, { timeoutMs: 7000, label: `${label}: mic + gate worklet` });
        ok = true;
      } catch {}
      return ok;
    };

    const readInfo = () => {
      const t = tracks.mic, p = t && processors.get(t), d = audioDiagnostics(), a = __qa.snapshot();
      const gateCalls = a.addModuleCalls.filter(c => /\/gate\.js$/.test(c.url));
      const lastGate = gateCalls[gateCalls.length - 1] || null;
      return {
        hasTrack: !!t, trackId: t?.id || null, readyState: t?.readyState || null,
        hasProcessor: !!p, hasGate: !!p?.gate, gateIsWorklet: !!p?.gate && p.gate instanceof AudioWorkletNode,
        gateInputs: p?.gate?.numberOfInputs ?? null, gateOutputs: p?.gate?.numberOfOutputs ?? null,
        filterType: p?.filter?.type || null, highpass: p?.filter?.frequency?.value ?? null,
        processors: processors.size, voiceMeters: typeof voiceMeters !== 'undefined' ? voiceMeters.size : null,
        inputCtxNull: typeof ctx !== 'undefined' && ctx === null, inputCtxState: typeof ctx !== 'undefined' && ctx ? ctx.state : null,
        inputContextId: lastGate?.ctxId ?? null,
        outputState: d.output.state, outputCreateCount: d.output.createCount, outputCloseCount: d.output.closeCount,
        activeRoutes: d.activeRoutes, domAudios: document.querySelectorAll('#audios audio').length,
        roomHidden: document.getElementById('room').hidden, tracksKeys: Object.keys(tracks || {}),
        micButtonText: document.getElementById('mic').textContent,
        toast: { text: document.getElementById('toast').textContent, hidden: document.getElementById('toast').hidden },
        gateCalls, addModuleCalls: a.addModuleCalls, appContextsAlive: a.appContextsAlive,
        contexts: a.contexts.map(c => ({ id: c.id, own: c.own, state: c.state })), errors: a.errors,
      };
    };

    const leaveAndRead = async () => {
      document.getElementById('leave').click();
      const start = performance.now();
      while (performance.now() - start < 8000) {
        if (!room && audioDiagnostics().output.state === 'closed') break;
        await __qa.sleep(60);
      }
      await __qa.sleep(320);
      const d = audioDiagnostics(), a = __qa.snapshot();
      return {
        room: room === null, outputState: d.output.state, outputCreateCount: d.output.createCount, outputCloseCount: d.output.closeCount,
        debugOutputCtxNull: window.soundIsleAudioDebug.outputCtx === null,
        inputCtxNull: ctx === null, processors: processors.size,
        tracksKeys: Object.keys(tracks || {}), tracksMic: tracks.mic ?? null, tracksSound: tracks.sound ?? null,
        domAudios: document.querySelectorAll('#audios audio').length,
        voiceMeters: typeof voiceMeters !== 'undefined' ? voiceMeters.size : null,
        appContextsAlive: a.appContextsAlive, nonClosedAppContexts: a.appContextsAlive.filter(s => s !== 'closed').length,
        gateCalls: a.addModuleCalls.filter(c => /\/gate\.js$/.test(c.url)),
        errors: a.errors,
      };
    };

    const assertClosed = (label, left, expectedCount) => {
      r.ok(`${label}：输出 AudioContext 已关闭（state=closed、create/close=${expectedCount}/${expectedCount}、debug.outputCtx=null）`,
        left.outputState === 'closed' && left.outputCreateCount === expectedCount && left.outputCloseCount === expectedCount && left.debugOutputCtxNull === true,
        JSON.stringify({ state: left.outputState, create: left.outputCreateCount, close: left.outputCloseCount, debugNull: left.debugOutputCtxNull }));
      r.ok(`${label}：输入 AudioContext 已关闭/置空（ctx=null、无非 closed 应用上下文）`,
        left.inputCtxNull === true && left.nonClosedAppContexts === 0,
        JSON.stringify({ ctxNull: left.inputCtxNull, contexts: left.appContextsAlive }));
      r.ok(`${label}：输入处理链释放（processors=0、tracks 清空、voiceMeters=0、DOM 锚点=0、room 已离开）`,
        left.processors === 0 && left.tracksKeys.length === 0 && left.tracksMic === null && left.voiceMeters === 0 && left.domAudios === 0 && left.room === true,
        JSON.stringify({ processors: left.processors, tracks: left.tracksKeys, voiceMeters: left.voiceMeters, dom: left.domAudios, room: left.room }));
      r.equal(`${label}：无未捕获错误`, (left.errors || []).length, 0);
    };

    const attachShare = async round => {
      await callPageFn(page, async (peerId, freq) => {
        const tone = await __qa.attachTone(peerId, 'sound', { freq, amp: 0.02, peer: { name: 'QA重连共享', screen: true, sound: true, mic: false } });
        return tone;
      }, `qa-rejoin-${round}`, 550 + round * 20);
      await ctx.waitForPage(page, () => {
        const d = audioDiagnostics();
        return d.activeRoutes === 1 && d.output.state === 'running' && d.routes[0]?.anchorPaused === false && d.routes[0]?.currentTime > 0.15;
      }, { timeoutMs: 9000, label: `share route ready (round ${round})` });
    };

    // ---------- Initial join: share route (creates output ctx) + mic (creates input ctx + gate worklet) ----------
    await attachShare(0);
    const initialOpened = await openMic('initial');
    const initial = await callPageFn(page, readInfo);
    r.evidence('initial', initial);
    r.ok('首次入房开麦：tracks.mic live、speech-gate 为真实 AudioWorkletNode、processor/filter 就绪、高通 65Hz',
      initialOpened && initial.hasTrack && initial.readyState === 'live' && initial.hasProcessor && initial.gateIsWorklet && initial.gateInputs === 1 && initial.gateOutputs === 1 && initial.filterType === 'highpass' && Math.abs(initial.highpass - 65) < 0.5,
      JSON.stringify({ opened: initialOpened, track: initial.trackId, worklet: initial.gateIsWorklet, highpass: initial.highpass }));
    r.ok('首次开麦：输入 ctx running、processor=1、自语音电平表=1、输出 running、1 条远端共享路由',
      initial.inputCtxState === 'running' && initial.processors === 1 && initial.voiceMeters === 1 && initial.outputState === 'running' && initial.activeRoutes === 1,
      JSON.stringify({ ctx: initial.inputCtxState, processors: initial.processors, meters: initial.voiceMeters, output: initial.outputState, routes: initial.activeRoutes }));
    r.ok('首次开麦：gate.js 的 addModule 调用 1 次、成功、绑定当前输入 ctx；无错误/错误 toast',
      initial.gateCalls.length === 1 && initial.gateCalls[0].ok === true && initial.gateCalls[0].ctxId != null && initial.gateCalls[0].ctxState === 'running' && (initial.errors || []).length === 0 && !/InvalidState|Failed|无法|失败/i.test(initial.toast.text || ''),
      JSON.stringify({ calls: initial.gateCalls, errors: initial.errors, toast: initial.toast }));
    const initialCtxId = initial.inputContextId;
    r.ok('首次开麦：addModule 的 URL 指向本地 /gate.js（真实模块路径）', initial.gateCalls[0].url.endsWith('/gate.js'), initial.gateCalls[0].url);

    // ---------- Leave #1 ----------
    const left1 = await callPageFn(page, leaveAndRead);
    await callPageFn(page, () => { __qa.stopAllTones(); __qa.releaseAllTaps(); return true; });
    r.evidence('leftAfterInitial', left1);
    assertClosed('首次离开', left1, 1);

    // ---------- Two rejoin -> open mic -> share -> leave cycles ----------
    let prevCtxId = initialCtxId;
    for (const round of [1, 2]) {
      await ctx.joinRoom(page);
      const afterJoin = await callPageFn(page, readInfo);
      const opened = await openMic(`rejoin-${round}`);
      const info = await callPageFn(page, readInfo);
      r.evidence(`rejoin${round}Info`, info);
      r.ok(`第 ${round} 次重连后再次开麦：tracks.mic live、speech-gate AudioWorkletNode 创建成功、processor 就绪、高通 65Hz`,
        opened && info.hasTrack && info.readyState === 'live' && info.hasProcessor && info.gateIsWorklet && info.gateInputs === 1 && info.gateOutputs === 1 && info.filterType === 'highpass' && Math.abs(info.highpass - 65) < 0.5,
        JSON.stringify({ opened, track: info.trackId, live: info.readyState, worklet: info.gateIsWorklet, highpass: info.highpass, toast: info.toast }));
      r.ok(`第 ${round} 次重连后：新输入 ctx running、processor=1、voiceMeters=1、无未捕获错误、无 InvalidStateError/错误 toast`,
        info.inputCtxState === 'running' && info.processors === 1 && info.voiceMeters === 1 && (info.errors || []).length === 0 && !/InvalidState|Failed|无法|失败/i.test(info.toast.text || ''),
        JSON.stringify({ ctx: info.inputCtxState, processors: info.processors, meters: info.voiceMeters, errors: info.errors, toast: info.toast }));
      const gateCalls = info.gateCalls;
      const last = gateCalls[gateCalls.length - 1] || {};
      r.equal(`第 ${round} 次重连后：gate.js addModule 累计调用 ${round + 1} 次（每次新输入 ctx 都重新加载）`, gateCalls.length, round + 1);
      r.ok(`第 ${round} 次重连后：最新 addModule 成功且绑定新的输入 ctx（ctxId=${last.ctxId} 与旧 ctxId=${prevCtxId} 不同、非 QA 调用）`,
        last.ok === true && last.ctxId != null && last.ctxId !== prevCtxId && last.ctxState === 'running' && last.own === false,
        JSON.stringify({ last, prevCtxId, all: gateCalls.map(c => ({ ok: c.ok, ctxId: c.ctxId, at: Math.round(c.at) })) }));
      r.ok(`第 ${round} 次重连后：重连前旧输出 ctx 保持 closed、尚未创建新输出（output.createCount=${afterJoin.outputCreateCount}、state=${afterJoin.outputState}）`,
        afterJoin.outputState === 'closed' && afterJoin.outputCreateCount === round,
        JSON.stringify({ state: afterJoin.outputState, create: afterJoin.outputCreateCount, close: afterJoin.outputCloseCount }));
      prevCtxId = last.ctxId;
      // Attach a share route so the output ctx + anchors are exercised while the newly opened mic is live.
      await attachShare(round);
      const playing = await callPageFn(page, readInfo);
      r.ok(`第 ${round} 次重连后：新开麦 + 远端共享声音同时运行（activeRoutes=1、DOM 锚点=1、output=running、gate 仍为 worklet、无错误）`,
        playing.activeRoutes === 1 && playing.domAudios === 1 && playing.outputState === 'running' && playing.outputCreateCount === round + 1 && playing.gateIsWorklet === true && (playing.errors || []).length === 0,
        JSON.stringify({ routes: playing.activeRoutes, dom: playing.domAudios, output: playing.outputState, outputCreate: playing.outputCreateCount, gate: playing.gateIsWorklet }));
      const left = await callPageFn(page, leaveAndRead);
      await callPageFn(page, () => { __qa.stopAllTones(); __qa.releaseAllTaps(); return true; });
      r.evidence(`leftAfterRejoin${round}`, left);
      assertClosed(`第 ${round} 次重连后离开`, left, round + 1);
    }

    r.note('本组覆盖 lead 指出的回归：closeInputAudio 后 moduleReady 未重置会导致 leave→rejoin→开麦时 new AudioWorkletNode 失败；现由 ensureGateModule 按输入 ctx 重新 addModule，addModule 调用次数=1→2→3 且 ctxId 各不相同。');
    r.note('开麦为真实 fake 麦克风（--use-fake-device-for-media-stream）；离开/重新加入走真实 #leave/#join 按钮与本地信令桩；无 SFU。');
  },
};
