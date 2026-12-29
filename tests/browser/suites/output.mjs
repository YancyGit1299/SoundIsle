// 4) Output device failure fallback + recovery. NOT a real Bluetooth/USB test:
// - baseline switch uses Chrome's own "Fake Audio Output 1" sink (real setSinkId API, fake device)
// - failure is injected at AudioContext.setSinkId (NotFoundError); device disappearance is
//   injected by hiding the selected id from enumerateDevices + synthetic devicechange event.
export default {
  id: 'output',
  title: '输出设备：setSinkId 拒绝→回退默认/清空选择/toast/诊断/恢复播放；devicechange 设备消失→回退；恢复后重新应用（全部为故障注入，非真实蓝牙/USB）',
  tags: [
    '真实 Chrome 中执行（真实 app.js 输出设备 UI、真实 AudioContext.setSinkId 到 Chrome Fake Audio Output、真实 devicechange 监听、真实 Analyser RMS）',
    '合成音频（oscillator→MediaStreamDestination 远端音轨）',
    '故障注入：setSinkId 拒绝（NotFoundError）、enumerateDevices 隐藏所选设备 + 合成 devicechange 事件；Chrome Fake Audio Output 非真实硬件',
  ],
  async run(ctx) {
    const { recorder: r, callPageFn, delay } = ctx;
    const page = await ctx.openAppPage({ join: true });
    const attached = await callPageFn(page, async () => {
      const voice = await __qa.attachTone('qa-out', 'mic', { freq: 360, amp: 0.03, peer: { name: 'QA输出设备' } });
      return voice;
    });
    const voiceId = attached.trackId;
    await ctx.waitForPage(page, () => {
      const d = audioDiagnostics();
      return d.activeRoutes === 1 && d.output.state === 'running' && d.routes[0]?.anchorPaused === false && d.routes[0]?.currentTime > 0.2;
    }, { timeoutMs: 12000, label: 'output test route playing' });
    const tap = await callPageFn(page, tid => __qa.tapTrack(tid), voiceId);
    r.ok('输出设备测试路由探针就绪', tap.ok && tap.sourceKind === 'stream', JSON.stringify(tap));
    await delay(300);

    const scenario = await callPageFn(page, async ([routeTrackId]) => {
      const sleep = __qa.sleep;
      const snap = async () => {
        const d = audioDiagnostics(), a = __qa.snapshot();
        const rv = d.routes.find(x => x.peerId === 'qa-out') || {};
        const rms = await __qa.measureTracks([routeTrackId], 360);
        const anchors = __qa.audioElements();
        return {
          output: {
            state: d.output.state, requestedSink: d.output.requestedSink, appliedSink: d.output.appliedSink,
            sinkError: d.output.sinkError ? { ...d.output.sinkError } : null, sinkErrors: d.output.sinkErrors.length,
            sinkEvents: d.output.sinkEvents.map(e => ({ reason: e.reason, requested: e.requested, ok: e.ok, errorName: e.errorName })),
            sinkSupported: d.output.sinkSupported, createCount: d.output.createCount, closeCount: d.output.closeCount,
            ctxSinkId: window.soundIsleAudioDebug.outputCtx?.sinkId ?? null,
          },
          deviceChanges: d.deviceChanges, summary: d.summary.reason,
          route: { reason: rv.reason, reasons: rv.reasons, conclusion: rv.conclusion, targetGain: rv.targetGain, gainNodeValue: rv.gainNodeValue, anchorMuted: rv.anchorMuted, anchorPaused: rv.anchorPaused, playBlocked: rv.playBlocked, playFailures: rv.playFailures, sinkError: rv.sinkError ? { ...rv.sinkError } : null, currentTime: rv.currentTime },
          rms: rms[0].rms,
          anchors: anchors.map(x => ({ paused: x.paused, muted: x.muted, currentTime: x.currentTime, connected: x.connected })),
          outValue: document.getElementById('outDevice').value,
          speakerValue: document.getElementById('speakerSelect').value,
          outOptions: [...document.getElementById('outDevice').options].map(o => o.value),
          toast: { text: document.getElementById('toast').textContent, visible: !document.getElementById('toast').hidden },
          audit: { sinkCalls: a.sinkCalls.map(e => ({ kind: e.kind, sink: e.sink, injected: e.injected, ok: e.ok, error: e.error })), playCalls: a.playCalls.length, errors: a.errors },
        };
      };
      const choose = value => {
        const el = document.getElementById('outDevice');
        el.value = value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const clearToast = () => { const t = document.getElementById('toast'); t.hidden = true; t.textContent = ''; };
      const waitFor = async (predicate, ms = 6000) => {
        const start = performance.now();
        while (performance.now() - start < ms) {
          try { if (predicate()) return true; } catch {}
          await sleep(50);
        }
        return false;
      };
      const options = [...document.getElementById('outDevice').options].map(o => ({ value: o.value, text: o.textContent }));
      const speakerOptions = [...document.getElementById('speakerSelect').options].map(o => ({ value: o.value, text: o.textContent }));
      const target = options.find(o => o.value);
      if (!target) return { error: 'no non-default output device option', options };

      const before = await snap();
      const sinkCallBase = before.audit.sinkCalls.length;

      // A) baseline: real setSinkId to Chrome's local Fake Audio Output 1 (not real hardware)
      choose(target.value);
      await waitFor(() => audioDiagnostics().output.appliedSink === target.value);
      await sleep(260);
      const realSwitch = await snap();

      // back to default through the real UI
      choose('');
      await waitFor(() => audioDiagnostics().output.appliedSink === '' && audioDiagnostics().output.requestedSink === '');
      await sleep(240);
      const backToDefault = await snap();

      // B) injected setSinkId rejection on non-empty sink -> fallback to default
      __qa.setSinkBehavior({ rejectNonEmpty: true });
      clearToast();
      choose(target.value);
      const failureReached = await waitFor(() => {
        const o = audioDiagnostics().output;
        return !!o.sinkError && o.sinkError.reason === 'select' && document.getElementById('outDevice').value === '' && o.appliedSink === '';
      });
      await sleep(420);
      const injectedFailure = await snap();
      injectedFailure.failureReached = failureReached;
      injectedFailure.sinkCallsSince = injectedFailure.audit.sinkCalls.slice(sinkCallBase);
      const uiFail = await __qa.readDiagUi();

      // C) recovery: clear injection, select the device again through the UI
      __qa.setSinkBehavior(null);
      choose(target.value);
      await waitFor(() => audioDiagnostics().output.appliedSink === target.value && !audioDiagnostics().output.sinkError);
      await sleep(300);
      const recovered = await snap();
      choose('');
      await waitFor(() => audioDiagnostics().output.appliedSink === '' && audioDiagnostics().output.requestedSink === '');
      await sleep(240);
      const defaultAgain = await snap();

      // D) devicechange fault injection: selected device disappears from enumerateDevices
      choose(target.value);
      await waitFor(() => audioDiagnostics().output.appliedSink === target.value);
      await sleep(220);
      const beforeVanish = await snap();
      const originalEnumerate = MediaDevices.prototype.enumerateDevices;
      window.__qaOriginalEnumerate = originalEnumerate;
      MediaDevices.prototype.enumerateDevices = async function () {
        const list = await originalEnumerate.call(this);
        return list.filter(d => d.deviceId !== target.value);
      };
      const changesBefore = audioDiagnostics().deviceChanges;
      clearToast();
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
      const vanishReached = await waitFor(() => {
        const d = audioDiagnostics();
        return d.deviceChanges > changesBefore && d.output.sinkError?.reason === 'devicechange' && document.getElementById('outDevice').value === '';
      });
      await sleep(450);
      const vanished = await snap();
      vanished.vanishReached = vanishReached;
      vanished.changesBefore = changesBefore;
      const uiVanish = await __qa.readDiagUi();

      // E) restore enumerateDevices + real devicechange -> stable playback, then re-select device
      MediaDevices.prototype.enumerateDevices = originalEnumerate;
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
      const restoreReached = await waitFor(() => audioDiagnostics().deviceChanges > changesBefore + 1);
      await sleep(480);
      const restoredDevice = await snap();
      restoredDevice.restoreReached = restoreReached;
      choose(target.value);
      await waitFor(() => audioDiagnostics().output.appliedSink === target.value && !audioDiagnostics().output.sinkError);
      await sleep(320);
      const recoveredAgain = await snap();

      return {
        options, speakerOptions, target, before, realSwitch, backToDefault, injectedFailure,
        uiFailText: uiFail.text, recovered, defaultAgain, beforeVanish, vanished, uiVanishText: uiVanish.text,
        restoredDevice, recoveredAgain, errors: __qa.snapshot().errors,
      };
    }, [voiceId]);

    if (scenario.error) {
      r.ok('发现可用的非默认输出设备选项（Chrome Fake Audio Output）', false, scenario.error);
      return;
    }
    r.evidence('devices', { options: scenario.options, speakerOptions: scenario.speakerOptions, target: scenario.target });
    r.evidence('before', scenario.before);
    r.evidence('realSwitch', scenario.realSwitch);
    r.evidence('injectedFailure', scenario.injectedFailure);
    r.evidence('recovered', scenario.recovered);
    r.evidence('beforeVanish', scenario.beforeVanish);
    r.evidence('vanished', scenario.vanished);
    r.evidence('restoredDevice', scenario.restoredDevice);
    r.evidence('recoveredAgain', scenario.recoveredAgain);
    r.note('设备名称/ID 来自 Chrome 的 Fake Audio Output（--use-fake-device-for-media-stream），不是物理蓝牙/USB/耳机；真实硬件热插拔未验证。');
    r.note('“setSinkId 拒绝”由页面内 AudioContext.setSinkId 包装器注入 DOMException NotFoundError；“设备消失”由隐藏所选 deviceId 的 enumerateDevices + 合成 devicechange 事件注入，绝不改动系统设备。');

    const d0 = scenario.before;
    r.ok('起始：路由在默认输出播放、RMS>0.02、无 sinkError、状态 running', d0.route.reason === 'ok' && d0.rms > 0.02 && d0.output.sinkError === null && d0.output.state === 'running' && d0.anchors.every(a => a.paused === false && a.muted === true), JSON.stringify({ rms: d0.rms, reason: d0.route.reason, output: d0.output.state }));

    // A) real local fake-output switch
    const a = scenario.realSwitch;
    r.ok('基线（真实 setSinkId 到 Chrome Fake Audio Output 1）：applied=requested=ctx.sinkId=所选设备，下拉同步，sinkError=null',
      a.output.appliedSink === scenario.target.value && a.output.requestedSink === scenario.target.value && a.output.ctxSinkId === scenario.target.value && a.outValue === scenario.target.value && a.speakerValue === scenario.target.value && a.output.sinkError === null,
      JSON.stringify({ applied: a.output.appliedSink, ctx: a.output.ctxSinkId, outValue: a.outValue, speaker: a.speakerValue, error: a.output.sinkError }));
    r.ok('基线切换后仍在播放：output running、route ok、RMS>0.02、锚点未暂停', a.output.state === 'running' && a.route.reason === 'ok' && a.rms > 0.02 && a.anchors[0].paused === false, JSON.stringify({ state: a.output.state, reason: a.route.reason, rms: a.rms }));
    r.ok('回到默认输出：applied/requested 为空、sinkError 清空、仍在播放', scenario.backToDefault.output.appliedSink === '' && scenario.backToDefault.output.requestedSink === '' && scenario.backToDefault.output.sinkError === null && scenario.backToDefault.route.reason === 'ok' && scenario.backToDefault.rms > 0.02);

    // B) injected failure
    const f = scenario.injectedFailure;
    r.evidence('failureSinkCalls', f.sinkCallsSince);
    r.ok('故障注入触发：setSinkId(所选设备) 被拒绝且回退 setSinkId("") 成功（原型记录）',
      f.sinkCallsSince.some(c => c.injected === true && c.sink === scenario.target.value && c.ok === false && c.error === 'NotFoundError') && f.sinkCallsSince.some(c => c.injected === false && c.sink === '' && c.ok === true),
      JSON.stringify(f.sinkCallsSince.slice(-5)));
    r.ok('setSinkId 拒绝后回退默认：requestedSink/appliedSink=""、下拉清空、sinkError 保留',
      f.output.requestedSink === '' && f.output.appliedSink === '' && f.outValue === '' && f.speakerValue === '' && f.output.sinkError?.name === 'NotFoundError' && f.output.sinkError?.reason === 'select' && f.output.sinkError?.sink === scenario.target.value && f.output.sinkError?.fallbackAttempted === true && f.output.sinkError?.fallbackSucceeded === true,
      JSON.stringify({ output: f.output, outValue: f.outValue, speaker: f.speakerValue }));
    r.ok('回退后 toast 明确提示“所选扬声器不可用，已切回默认输出”（可见）', f.toast.visible === true && f.toast.text.includes('所选扬声器不可用') && f.toast.text.includes('切回默认输出'), JSON.stringify(f.toast));
    r.ok('回退后恢复播放：output running、锚点 paused=false、RMS>0.02、无 play 失败',
      f.output.state === 'running' && f.anchors[0].paused === false && f.anchors[0].muted === true && f.rms > 0.02 && f.route.playBlocked === false && f.route.playFailures === 0,
      JSON.stringify({ state: f.output.state, rms: f.rms, paused: f.anchors[0].paused }));
    r.ok('回退后路由诊断：reason=device-failed、reasons 含 device-failed、sinkError 在路由上可见、结论=输出设备失效，已回退默认输出',
      f.route.reason === 'device-failed' && f.route.reasons.includes('device-failed') && f.route.sinkError?.name === 'NotFoundError' && f.route.conclusion.includes('输出设备失效'),
      JSON.stringify({ reason: f.route.reason, reasons: f.route.reasons, conclusion: f.route.conclusion }));
    r.equal('回退后总体结论=device-failed', f.summary, 'device-failed');
    r.ok('sink 历史保留：sinkErrors>=1，sinkEvents 含失败(select, NotFoundError)与 fallback 成功记录',
      f.output.sinkErrors >= 1 && f.output.sinkEvents.some(e => e.reason === 'select' && e.ok === false && e.errorName === 'NotFoundError') && f.output.sinkEvents.some(e => e.reason === 'select-fallback' && e.ok === true),
      JSON.stringify({ sinkErrors: f.output.sinkErrors, sinkEvents: f.output.sinkEvents.slice(-4) }));
    r.include('诊断 UI 展示 sink 错误（NotFoundError / sink 错误 / 回退默认=成功）', scenario.uiFailText || '', 'sink 错误');
    r.include('诊断 UI 展示回退默认成功', scenario.uiFailText || '', '回退默认=成功');
    r.include('诊断 UI 展示 device-failed 结论', scenario.uiFailText || '', 'device-failed');
    r.include('诊断 UI 展示“输出设备失效，已回退默认输出”', scenario.uiFailText || '', '输出设备失效，已回退默认输出');

    // C) recovery
    const rec = scenario.recovered;
    r.ok('清除注入并重新选择设备：applied=requested=ctx.sinkId=所选设备、sinkError 清空、下拉恢复',
      rec.output.appliedSink === scenario.target.value && rec.output.requestedSink === scenario.target.value && rec.output.ctxSinkId === scenario.target.value && rec.output.sinkError === null && rec.outValue === scenario.target.value && rec.speakerValue === scenario.target.value,
      JSON.stringify({ applied: rec.output.appliedSink, error: rec.output.sinkError, out: rec.outValue }));
    r.ok('恢复后路由结论回到 ok、总体结论 ok、RMS>0.02（播放未中断）', rec.route.reason === 'ok' && rec.summary === 'ok' && rec.rms > 0.02 && rec.anchors[0].paused === false, JSON.stringify({ reason: rec.route.reason, summary: rec.summary, rms: rec.rms }));

    // D) devicechange disappearance
    const v = scenario.vanished;
    r.ok('设备消失注入触发（真实 devicechange 监听 + 隐藏所选设备）：deviceChanges 增加、下拉清空、sinkError.reason=devicechange',
      v.vanishReached === true && v.deviceChanges > v.changesBefore && v.outValue === '' && v.speakerValue === '' && v.output.requestedSink === '' && v.output.appliedSink === '' && v.output.sinkError?.reason === 'devicechange' && v.output.sinkError?.name === 'NotFoundError' && v.output.sinkError?.message.includes('断开'),
      JSON.stringify({ reached: v.vanishReached, changes: v.deviceChanges, before: v.changesBefore, error: v.output.sinkError, out: v.outValue }));
    r.ok('设备消失后 toast 提示“所选扬声器已断开，已切回默认输出”', v.toast.visible === true && v.toast.text.includes('所选扬声器已断开') && v.toast.text.includes('切回默认输出'), JSON.stringify(v.toast));
    r.ok('设备消失后恢复播放：output running、锚点未暂停、RMS>0.02、summary=device-failed、路由 device-failed',
      v.output.state === 'running' && v.anchors[0].paused === false && v.anchors[0].muted === true && v.rms > 0.02 && v.summary === 'device-failed' && v.route.reason === 'device-failed',
      JSON.stringify({ state: v.output.state, rms: v.rms, summary: v.summary, reason: v.route.reason }));
    r.ok('设备消失事件进入 sink 历史：sinkEvents 含 devicechange 失败 + devicechange 恢复（setSinkId("") 成功）',
      v.output.sinkEvents.some(e => e.reason === 'devicechange' && e.ok === false && e.errorName === 'NotFoundError') && v.output.sinkEvents.some(e => e.reason === 'devicechange' && e.ok === true),
      JSON.stringify(v.output.sinkEvents.slice(-4)));
    r.include('诊断 UI 展示设备断开来源（devicechange / 所选扬声器已从系统断开）', scenario.uiVanishText || '', 'devicechange');
    r.include('诊断 UI 展示设备断开中文错误', scenario.uiVanishText || '', '所选扬声器已从系统断开');

    // E) device restored + re-select
    const rd = scenario.restoredDevice;
    r.ok('恢复 enumerateDevices 并再次 devicechange：监听再次触发、输出保持 running、RMS>0.02、锚点未暂停',
      rd.restoreReached === true && rd.deviceChanges >= v.changesBefore + 2 && rd.output.state === 'running' && rd.rms > 0.02 && rd.anchors[0].paused === false,
      JSON.stringify({ reached: rd.restoreReached, changes: rd.deviceChanges, state: rd.output.state, rms: rd.rms }));
    r.ok('设备列表恢复后重新选择设备：applied=ctx.sinkId=所选设备、sinkError 清空、路由/总体结论 ok、RMS>0.02',
      scenario.recoveredAgain.output.appliedSink === scenario.target.value && scenario.recoveredAgain.output.ctxSinkId === scenario.target.value && scenario.recoveredAgain.output.sinkError === null && scenario.recoveredAgain.route.reason === 'ok' && scenario.recoveredAgain.summary === 'ok' && scenario.recoveredAgain.rms > 0.02 && scenario.recoveredAgain.outValue === scenario.target.value,
      JSON.stringify({ applied: scenario.recoveredAgain.output.appliedSink, error: scenario.recoveredAgain.output.sinkError, reason: scenario.recoveredAgain.route.reason, summary: scenario.recoveredAgain.summary }));
    r.equal('全流程无未捕获页面错误', (scenario.errors || []).length, 0);
    r.note('本组不是真实蓝牙/USB 硬件测试：故障来自 setSinkId 注入与设备列表/devicechange 注入；真实物理设备断连/切换、真实耳机听感均未验证。');
    r.note('“真实 setSinkId 到 Chrome Fake Audio Output 1”是真实 Chrome API 行为（本机 headless 环境），但输出设备是 Chrome 的假设备，不是物理声卡。');
  },
};
