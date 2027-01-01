// 5) Remote audio diagnostics: classification + UI for autoplay block (injected play
// NotAllowedError), real track.stop() -> track-ended, track mute/unmute events,
// outputCtx suspended, and element-muted non-misclassification for muted anchors.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export default {
  id: 'diagnostics',
  title: '远端音频诊断：NotAllowedError 自动播放拦截、track ended（真实 track.stop）、track mute、输出 context suspended 分类与 UI 展示；常驻 muted 锚点不误报 element-muted',
  tags: [
    '真实 Chrome 中执行（真实 app.js 诊断分类/设置面板 UI、真实 MediaStreamTrack.stop()、真实 outputCtx.suspend()、真实 track mute/unmute 事件监听、真实 Analyser RMS）',
    '合成音频（oscillator→MediaStreamDestination 远端音轨）；故障注入：play() 拒绝 NotAllowedError、track mute/unmute 合成事件、阻塞 outputCtx.resume 以观察 output-suspended',
  ],
  async run(ctx) {
    const { recorder: r, callPageFn, delay } = ctx;
    const page = await ctx.openAppPage({ join: true });
    const attached = await callPageFn(page, async () => {
      const voice = await __qa.attachTone('qa-diag', 'mic', { freq: 330, amp: 0.03, peer: { name: 'QA诊断' } });
      return voice;
    });
    const trackId = attached.trackId;
    await ctx.waitForPage(page, () => {
      const d = audioDiagnostics();
      return d.activeRoutes === 1 && d.output.state === 'running' && d.routes[0]?.anchorPaused === false && d.routes[0]?.currentTime > 0.2;
    }, { timeoutMs: 12000, label: 'diagnostics route playing' });
    const tap = await callPageFn(page, tid => __qa.tapTrack(tid), trackId);
    r.ok('诊断测试路由探针就绪', tap.ok && tap.sourceKind === 'stream', JSON.stringify(tap));
    await delay(300);

    // ---------- Normal: muted anchor by design must NOT be classified as element-muted ----------
    const normal = await callPageFn(page, async ([tid]) => {
      await __qa.sleep(150);
      const d = audioDiagnostics();
      const rv = d.routes.find(x => x.peerId === 'qa-diag');
      const ui = await __qa.readDiagUi();
      const rms = await __qa.measureTracks([tid], 320);
      return {
        route: { reason: rv.reason, reasons: rv.reasons, conclusion: rv.conclusion, anchorMuted: rv.anchorMuted, anchorPaused: rv.anchorPaused, elementMuted: rv.elementMuted, muted: rv.muted, routeMuted: rv.routeMuted, volume: rv.volume, targetGain: rv.targetGain, gainNodeValue: rv.gainNodeValue, playError: rv.playError },
        summary: d.summary, rms: rms[0].rms,
        classifyPureElementMuted: classifyRemoteAudio({ elementMuted: true, elementPaused: false, readyState: 4 }),
        classifyPureOk: classifyRemoteAudio({ elementMuted: false, elementPaused: false, readyState: 4 }),
        uiText: ui.text, unlock: { required: d.unlockRequired, visible: d.unlockVisible, hidden: document.getElementById('unlock').hidden },
      };
    }, [trackId]);
    r.evidence('normal', normal);
    r.ok('正常状态：route reason=ok、reasons=[ok]、summary=ok，即使锚点设计上恒 muted', normal.route.reason === 'ok' && JSON.stringify(normal.route.reasons) === '["ok"]' && normal.summary.reason === 'ok' && normal.route.anchorMuted === true && normal.route.anchorPaused === false, JSON.stringify({ reason: normal.route.reason, reasons: normal.route.reasons, anchorMuted: normal.route.anchorMuted, elementMuted: normal.route.elementMuted }));
    r.ok('常驻 muted 锚点不被误报：anchorMuted=true / elementMuted(原始元素)=true，但 routeMuted=false、无 element-muted 原因', normal.route.anchorMuted === true && normal.route.elementMuted === true && normal.route.routeMuted === false && !normal.route.reasons.includes('element-muted') && normal.route.reason === 'ok');
    r.above('正常状态真实 RMS > 0.02（诊断 ok 有信号支撑）', normal.rms, 0.02, `rms=${normal.rms}`);
    r.equal('纯分类函数：elementMuted=true → reason=element-muted（分支存在，浏览器锚点路径按设计排除）', normal.classifyPureElementMuted.reason, 'element-muted');
    r.include('纯分类：element-muted 结论文案', normal.classifyPureElementMuted.conclusion, '音频元素处于静音状态');
    r.include('UI：正常总体结论显示“远端音频正常播放 [ok]”', normal.uiText, '远端音频正常播放 [ok]');
    r.ok('UI：正常状态不出现 element-muted / autoplay-blocked / track-muted', !normal.uiText.includes('element-muted') && !normal.uiText.includes('autoplay-blocked') && !normal.uiText.includes('track-muted'), '');
    r.ok('正常状态无需解锁，#unlock 隐藏', normal.unlock.required === false && normal.unlock.visible === false && normal.unlock.hidden === true);

    // ---------- Track mute / unmute events ----------
    const trackMute = await callPageFn(page, async ([tid]) => {
      const track = peers.get('qa-diag').tracks.mic;
      const snap = async () => {
        const d = audioDiagnostics();
        const rv = d.routes.find(x => x.peerId === 'qa-diag');
        const anchor = __qa.anchorState('qa-diag', 'mic');
        return {
          reason: rv.reason, reasons: rv.reasons, conclusion: rv.conclusion, trackMuted: rv.trackMuted,
          trackEvents: rv.trackEvents, summary: d.summary.reason,
          anchorPaused: anchor.paused, anchorMuted: anchor.muted, currentTime: anchor.currentTime,
        };
      };
      const before = await snap();
      track.dispatchEvent(new Event('mute')); // fault injection: synthetic track mute event (local WebAudio tracks do not natively mute)
      await __qa.sleep(240);
      const muted = await snap();
      const rmsMuted = await __qa.measureTracks([tid], 300);
      const uiMuted = await __qa.readDiagUi();
      track.dispatchEvent(new Event('unmute'));
      await __qa.sleep(240);
      const unmuted = await snap();
      const uiUnmuted = await __qa.readDiagUi();
      return { before, muted, unmuted, rmsMuted: rmsMuted[0].rms, uiMuted: uiMuted.text, uiUnmuted: uiUnmuted.text };
    }, [trackId]);
    r.evidence('trackMute', { before: trackMute.before, muted: trackMute.muted, unmuted: trackMute.unmuted, rmsMuted: trackMute.rmsMuted });
    r.ok('track mute（合成 mute 事件）：trackMuted=true、trackEvents.mute>=1、reason=track-muted、reasons=[track-muted]、结论=远端轨道暂时静默（track muted）',
      trackMute.muted.trackMuted === true && trackMute.muted.trackEvents.mute >= 1 && trackMute.muted.reason === 'track-muted' && JSON.stringify(trackMute.muted.reasons) === '["track-muted"]' && trackMute.muted.conclusion.includes('远端轨道暂时静默'),
      JSON.stringify({ trackMuted: trackMute.muted.trackMuted, events: trackMute.muted.trackEvents, reason: trackMute.muted.reason, reasons: trackMute.muted.reasons }));
    r.equal('track mute 时总体结论=track-muted', trackMute.muted.summary, 'track-muted');
    r.ok('track mute 只影响诊断，不暂停锚点/不丢信号：paused=false、RMS>0.02', trackMute.muted.anchorPaused === false && trackMute.muted.anchorMuted === true && trackMute.rmsMuted > 0.02, JSON.stringify({ paused: trackMute.muted.anchorPaused, rms: trackMute.rmsMuted }));
    r.include('UI 展示 track-muted 结论文案', trackMute.uiMuted, 'track-muted');
    r.include('UI 展示“远端轨道暂时静默（track muted）”', trackMute.uiMuted, '远端轨道暂时静默');
    r.ok('track unmute 后：trackMuted=false、trackEvents.unmute>=1、reason=ok、summary=ok', trackMute.unmuted.trackMuted === false && trackMute.unmuted.trackEvents.unmute >= 1 && trackMute.unmuted.reason === 'ok' && trackMute.unmuted.summary === 'ok', JSON.stringify({ trackMuted: trackMute.unmuted.trackMuted, events: trackMute.unmuted.trackEvents, reason: trackMute.unmuted.reason }));
    r.include('unmute 后 UI 恢复“远端音频正常播放 [ok]”', trackMute.uiUnmuted, '远端音频正常播放 [ok]');

    // ---------- Track ended via REAL synthetic MediaStreamTrack.stop() ----------
    const ended = await callPageFn(page, async () => {
      const tone = await __qa.makeTone({ freq: 440, amp: 0.03, tag: 'qa-end-tone' });
      receive({ t: 'peer', info: { id: 'qa-end', avatar: 2, name: 'QA轨道结束', ch: 0, mic: true, screen: false, sound: false, ptt: false, deaf: false } });
      attach(peers.get('qa-end'), 'mic', __qa.trackOf(tone.id));
      let start = performance.now();
      while (performance.now() - start < 6000 && !(audioDiagnostics().activeRoutes === 2 && audioDiagnostics().routes.every(x => x.anchorPaused === false && x.currentTime > 0.1))) await __qa.sleep(60);
      const before = { activeRoutes: audioDiagnostics().activeRoutes, activeElements: document.querySelectorAll('#audios audio').length, trackReadyState: peers.get('qa-end').tracks.mic?.readyState };
      peers.get('qa-end').tracks.mic.stop(); // real MediaStreamTrack.stop()
      const stopReadyState = peers.get('qa-end').tracks.mic?.readyState;
      start = performance.now();
      let released = false;
      while (performance.now() - start < 5000) {
        const d = audioDiagnostics();
        if (d.routes.length === 1 && d.recentRoutes.some(x => x.endReason === 'track-ended' || x.reason === 'track-ended')) { released = true; break; }
        await __qa.sleep(70);
      }
      await __qa.sleep(240);
      const d = audioDiagnostics();
      const latest = d.recentRoutes[d.recentRoutes.length - 1];
      const rv = d.routes[0];
      const ui = await __qa.readDiagUi();
      return {
        before, stopReadyState, released,
        after: {
          activeRoutes: d.activeRoutes, domAudios: document.querySelectorAll('#audios audio').length, summary: d.summary.reason,
          remainingReason: rv?.reason, remainingPeer: rv?.peerId,
          trackCleared: peers.get('qa-end').tracks.mic == null, routeRemoved: !peers.get('qa-end').audioRoutes?.mic, anchorRemoved: !peers.get('qa-end').audios?.mic,
          recentCount: d.recentRoutes.length, recentEndReasons: d.recentRoutes.map(x => x.endReason),
        },
        latest: latest ? { peerId: latest.peerId, kind: latest.kind, endReason: latest.endReason, reason: latest.reason, reasons: latest.reasons, conclusion: latest.conclusion, releasedAt: latest.releasedAt, trackReadyState: latest.trackReadyState } : null,
        uiText: ui.text,
      };
    });
    r.evidence('trackEnded', ended);
    r.ok('停止前 2 条路由播放中；真实 track.stop() 后 readyState=ended', ended.before.activeRoutes === 2 && ended.before.trackReadyState === 'live' && ended.stopReadyState === 'ended', JSON.stringify({ before: ended.before, stopReadyState: ended.stopReadyState }));
    r.ok('track ended 被检测/释放（≤5s 轮询或 ended 事件）：路由数 2→1、锚点 2→1、p.tracks 清空、路由/锚点已移除', ended.released === true && ended.after.activeRoutes === 1 && ended.after.domAudios === 1 && ended.after.trackCleared === true && ended.after.routeRemoved === true && ended.after.anchorRemoved === true, JSON.stringify(ended.after));
    r.ok('recentRoutes 保留 track-ended 快照：endReason=track-ended、reason=track-ended、reasons 含 track-ended、结论=远端音频轨道已结束、trackReadyState=ended', ended.latest && ended.latest.endReason === 'track-ended' && ended.latest.reason === 'track-ended' && ended.latest.reasons.includes('track-ended') && ended.latest.conclusion.includes('远端音频轨道已结束') && ended.latest.trackReadyState === 'ended', JSON.stringify(ended.latest));
    r.ok('移除结束轨道后剩余主路由仍 ok、总体结论 ok', ended.after.remainingReason === 'ok' && ended.after.summary === 'ok', JSON.stringify({ remaining: ended.after.remainingReason, summary: ended.after.summary }));
    r.include('UI 展示“最近释放的路由”与 track-ended', ended.uiText, '最近释放的路由');
    r.include('UI 展示“结束原因=track-ended”', ended.uiText, '结束原因=track-ended');
    r.include('UI 展示“远端音频轨道已结束”', ended.uiText, '远端音频轨道已结束');

    // ---------- Autoplay blocked: injected play() NotAllowedError -> unlock UI -> unlockAudio recovery ----------
    const autoplay = await callPageFn(page, async ([tid]) => {
      const clearToast = () => { const t = document.getElementById('toast'); t.hidden = true; t.textContent = ''; };
      const snap = async () => {
        const d = audioDiagnostics(), a = __qa.snapshot();
        const rv = d.routes.find(x => x.peerId === 'qa-diag');
        const anchors = __qa.audioElements();
        const rms = await __qa.measureTracks([tid], 320);
        return {
          unlockRequired: d.unlockRequired, unlockArmed: d.unlockArmed, unlockVisible: d.unlockVisible, unlockHidden: document.getElementById('unlock').hidden,
          summary: d.summary.reason,
          route: { reason: rv.reason, reasons: rv.reasons, conclusion: rv.conclusion, playBlocked: rv.playBlocked, playError: rv.playError ? { ...rv.playError } : null, playFailures: rv.playFailures, playSuccesses: rv.playSuccesses, anchorPaused: rv.anchorPaused, anchorMuted: rv.anchorMuted, autoplayBlocked: rv.autoplayBlocked },
          rms: rms[0].rms, anchors: anchors.map(x => ({ paused: x.paused, muted: x.muted })),
          toast: { text: document.getElementById('toast').textContent, visible: !document.getElementById('toast').hidden },
          playCalls: a.playCalls.map(e => ({ injected: e.injected, result: e.result })), errors: a.errors,
        };
      };
      const before = await snap();
      clearToast();
      const injected = __qa.rejectNextPlay(tid, { name: 'NotAllowedError', count: 1 });
      restoreRemotePlayback('qa-autoplay');
      await __qa.sleep(340);
      const blocked = await snap();
      const uiBlocked = await __qa.readDiagUi();
      __qa.clearPlayBehavior();
      document.getElementById('unlock').click();
      const start = performance.now();
      while (performance.now() - start < 3500 && !(audioDiagnostics().unlockRequired === false && audioDiagnostics().routes.find(x => x.peerId === 'qa-diag')?.reason === 'ok')) await __qa.sleep(60);
      await __qa.sleep(380);
      const unlocked = await snap();
      const uiUnlocked = await __qa.readDiagUi();
      return { injected, beforeReason: before.route.reason, blocked, unlocked, uiBlocked: uiBlocked.text, uiUnlocked: uiUnlocked.text };
    }, [trackId]);
    r.evidence('autoplay', { injected: autoplay.injected, blocked: autoplay.blocked, unlocked: autoplay.unlocked, beforeReason: autoplay.beforeReason, uiBlocked: autoplay.uiBlocked, uiUnlocked: autoplay.uiUnlocked });
    r.ok('故障注入生效：play 调用记录出现 injected=true → NotAllowedError', autoplay.injected.ok === true && autoplay.blocked.playCalls.some(c => c.injected === true && c.result === 'NotAllowedError'), JSON.stringify(autoplay.blocked.playCalls.slice(-3)));
    r.ok('自动播放被拦截：unlockRequired=true、unlockArmed=true、#unlock 可见（hidden=false）、总体结论=autoplay-blocked',
      autoplay.blocked.unlockRequired === true && autoplay.blocked.unlockArmed === true && autoplay.blocked.unlockVisible === true && autoplay.blocked.unlockHidden === false && autoplay.blocked.summary === 'autoplay-blocked',
      JSON.stringify({ required: autoplay.blocked.unlockRequired, armed: autoplay.blocked.unlockArmed, visible: autoplay.blocked.unlockVisible, hidden: autoplay.blocked.unlockHidden, summary: autoplay.blocked.summary }));
    r.ok('路由分类：reason=autoplay-blocked、reasons 含 autoplay-blocked、playBlocked=true、playError.name=NotAllowedError、结论=自动播放被浏览器拦截，请点击“开启声音”',
      autoplay.blocked.route.reason === 'autoplay-blocked' && autoplay.blocked.route.reasons.includes('autoplay-blocked') && autoplay.blocked.route.playBlocked === true && autoplay.blocked.route.playError?.name === 'NotAllowedError' && autoplay.blocked.route.conclusion.includes('自动播放被浏览器拦截'),
      JSON.stringify({ reason: autoplay.blocked.route.reason, reasons: autoplay.blocked.route.reasons, playError: autoplay.blocked.route.playError }));
    r.ok('自动播放拦截提示 toast 可见并含“浏览器限制了自动播放”“开启声音”', autoplay.blocked.toast.visible === true && autoplay.blocked.toast.text.includes('浏览器限制了自动播放') && autoplay.blocked.toast.text.includes('开启声音'), JSON.stringify(autoplay.blocked.toast));
    r.ok('拦截时锚点本身仍 playing（仅 play 调用被注入拒绝），RMS>0.02', autoplay.blocked.anchors[0].paused === false && autoplay.blocked.anchors[0].muted === true && autoplay.blocked.rms > 0.02, JSON.stringify({ paused: autoplay.blocked.anchors[0].paused, rms: autoplay.blocked.rms }));
    r.include('UI 展示 autoplay-blocked 与“自动播放被拦截，请点击“开启声音””', autoplay.uiBlocked, 'autoplay-blocked');
    r.include('UI 展示自动播放拦截中文结论', autoplay.uiBlocked, '自动播放被浏览器拦截，请点击');
    r.include('UI 展示解锁状态“需要“开启声音””', autoplay.uiBlocked, '需要“开启声音”');
    r.ok('点击 #unlock 后恢复：unlockRequired=false、#unlock 隐藏、playBlocked=false、playError=null、reason=ok、summary=ok、RMS>0.02',
      autoplay.unlocked.unlockRequired === false && autoplay.unlocked.unlockVisible === false && autoplay.unlocked.unlockHidden === true && autoplay.unlocked.route.playBlocked === false && autoplay.unlocked.route.playError === null && autoplay.unlocked.route.reason === 'ok' && autoplay.unlocked.summary === 'ok' && autoplay.unlocked.rms > 0.02,
      JSON.stringify({ unlock: autoplay.unlocked.unlockRequired, hidden: autoplay.unlocked.unlockHidden, route: autoplay.unlocked.route.reason, summary: autoplay.unlocked.summary, rms: autoplay.unlocked.rms }));
    r.include('解锁后 UI 恢复“远端音频正常播放 [ok]”', autoplay.uiUnlocked, '远端音频正常播放 [ok]');
    r.exclude('解锁后 UI 不再显示“需要“开启声音””', autoplay.uiUnlocked, '解锁: 需要“开启声音”');

    // ---------- Output context suspended: pure classification + UI, then recover; then real suspend self-heal ----------
    const suspended = await callPageFn(page, async ([tid]) => {
      const ac = window.soundIsleAudioDebug.outputCtx;
      const realResume = ac.resume.bind(ac);
      const hadArm = Object.prototype.hasOwnProperty.call(window, 'armAudioUnlock');
      const realArm = window.armAudioUnlock;
      let armCalls = 0;
      try { window.armAudioUnlock = () => { armCalls++; }; } catch {}
      ac.resume = () => new Promise(() => {}); // hold auto-recovery so the pure "suspended" classification is observable
      let suspendError = null;
      try { await ac.suspend(); } catch (e) { suspendError = e.name + ': ' + e.message; }
      await __qa.sleep(90);
      const d = audioDiagnostics();
      const rv = d.routes.find(x => x.peerId === 'qa-diag');
      const during = {
        state: ac.state, diagState: d.output.state, summary: d.summary.reason,
        route: { reason: rv.reason, reasons: rv.reasons, conclusion: rv.conclusion, contextState: rv.contextState },
        unlockRequired: d.unlockRequired, unlockVisible: d.unlockVisible, armCalls,
      };
      const ui = await __qa.readDiagUi();
      const d2 = audioDiagnostics();
      const rv2 = d2.routes.find(x => x.peerId === 'qa-diag');
      const duringUi = { state: ac.state, reason: rv2.reason, reasons: rv2.reasons, summary: d2.summary.reason, armCalls, unlockRequired: d2.unlockRequired, unlockVisible: d2.unlockVisible };
      ac.resume = realResume;
      try { if (hadArm) window.armAudioUnlock = realArm; else delete window.armAudioUnlock; } catch { try { window.armAudioUnlock = realArm; } catch {} }
      await recoverOutputAudio('qa-suspend');
      await __qa.sleep(500);
      const rms = await __qa.measureTracks([tid], 320);
      const d3 = audioDiagnostics();
      const rv3 = d3.routes.find(x => x.peerId === 'qa-diag');
      const recovered = { state: ac.state, diagState: d3.output.state, summary: d3.summary.reason, reason: rv3.reason, reasons: rv3.reasons, rms: rms[0].rms, unlockRequired: d3.unlockRequired, unlockVisible: d3.unlockVisible };
      // real suspend with normal auto-recovery (no overrides)
      const beforeReal = ac.state;
      await ac.suspend();
      await __qa.sleep(850);
      const d4 = audioDiagnostics();
      const rv4 = d4.routes.find(x => x.peerId === 'qa-diag');
      const rms2 = await __qa.measureTracks([tid], 320);
      const heal = { before: beforeReal, after: ac.state, diagState: d4.output.state, reason: rv4.reason, summary: d4.summary.reason, stateEvents: d4.output.stateEvents.map(e => e.state), rms: rms2[0].rms, unlockRequired: d4.unlockRequired, unlockVisible: d4.unlockVisible, hidden: document.getElementById('unlock').hidden };
      return { during, duringUi, uiText: ui.text, recovered, heal, suspendError, errors: __qa.snapshot().errors };
    }, [trackId]);
    r.evidence('suspended', { during: suspended.during, duringUi: suspended.duringUi, recovered: suspended.recovered, heal: suspended.heal, suspendError: suspended.suspendError });
    r.equal('真实 outputCtx.suspend() 成功，期间 state=suspended', suspended.during.state, 'suspended');
    r.ok('挂起分类：reason=output-suspended、reasons=[output-suspended]、结论=输出音频上下文挂起，等待恢复或解锁、总体结论=output-suspended',
      suspended.during.route.reason === 'output-suspended' && JSON.stringify(suspended.during.route.reasons) === '["output-suspended"]' && suspended.during.route.conclusion.includes('输出音频上下文挂起') && suspended.during.summary === 'output-suspended',
      JSON.stringify({ reason: suspended.during.route.reason, reasons: suspended.during.route.reasons, summary: suspended.during.summary }));
    r.ok('挂起期间未误报 autoplay-blocked（armAudioUnlock 被测试抑制，unlockRequired=false）', suspended.during.unlockRequired === false && suspended.during.unlockVisible === false && suspended.during.armCalls === 0 && !suspended.during.route.reasons.includes('autoplay-blocked'), JSON.stringify({ armCalls: suspended.during.armCalls, unlockRequired: suspended.during.unlockRequired }));
    r.ok('UI 读取时（>220ms 解锁检查后）仍保持 output-suspended、unlockRequired=false（证明分类与解锁判定分离）', suspended.duringUi.reason === 'output-suspended' && suspended.duringUi.summary === 'output-suspended' && suspended.duringUi.unlockRequired === false && suspended.duringUi.state === 'suspended', JSON.stringify(suspended.duringUi));
    r.include('UI 展示 output-suspended 结论文案', suspended.uiText, 'output-suspended');
    r.include('UI 展示“输出音频上下文挂起，等待恢复或解锁”', suspended.uiText, '输出音频上下文挂起');
    r.include('UI 展示输出上下文状态 suspended', suspended.uiText, '输出上下文: suspended');
    r.ok('恢复（还原 resume + recoverOutputAudio）：context=running、reason=ok、summary=ok、RMS>0.02、unlockRequired=false', suspended.recovered.state === 'running' && suspended.recovered.reason === 'ok' && suspended.recovered.summary === 'ok' && suspended.recovered.rms > 0.02 && suspended.recovered.unlockRequired === false, JSON.stringify(suspended.recovered));
    r.ok('真实 suspend 自愈：~850ms 内自动恢复 running、reason=ok、summary=ok、RMS>0.02、无需解锁', suspended.heal.after === 'running' && suspended.heal.reason === 'ok' && suspended.heal.summary === 'ok' && suspended.heal.rms > 0.02 && suspended.heal.unlockRequired === false && suspended.heal.unlockVisible === false && suspended.heal.hidden === true, JSON.stringify(suspended.heal));
    r.ok('stateEvents 记录 suspended → running 自愈轨迹', suspended.heal.stateEvents.includes('suspended') && suspended.heal.stateEvents.lastIndexOf('running') > suspended.heal.stateEvents.lastIndexOf('suspended'), JSON.stringify(suspended.heal.stateEvents));
    r.equal('诊断全流程无未捕获页面错误', (suspended.errors || []).length, 0);

    // ---------- v18 schema 3: pause→resume pair, timestamps, and per-export window deltas ----------
    const transitionTest = await callPageFn(page, async () => {
      const modal = document.getElementById('modal');
      if (modal.open) document.getElementById('close').click();
      await __qa.sleep(150);
      const beforeAnchorEl = document.querySelector('#audios audio');
      const beforeAnchor = beforeAnchorEl ? { paused: beforeAnchorEl.paused, currentTime: beforeAnchorEl.currentTime } : null;
      const d0 = await window.soundIsleAudioDebug.diagnosticsFull();
      if (beforeAnchorEl) beforeAnchorEl.pause();
      await __qa.sleep(1400);
      const d1 = await window.soundIsleAudioDebug.diagnosticsFull();
      const afterAnchorEl = document.querySelector('#audios audio');
      return {
        beforeAnchor,
        afterAnchor: afterAnchorEl ? { paused: afterAnchorEl.paused, currentTime: afterAnchorEl.currentTime } : null,
        firstSample: d0.sampling,
        secondSample: d1.sampling,
        beforeTransitions: d0.runtime.elementTransitions,
        transitions: d1.runtime.elementTransitions,
        routeCounters: d1.runtime.routeCounters,
        delta: d1.runtime.elementTransitions.windowDelta,
        routeCountDelta: d1.runtime.routeCounters.windowDelta,
        errors: __qa.snapshot().errors,
      };
    });
    r.evidence('v18Transitions', {
      beforeAnchor: transitionTest.beforeAnchor, afterAnchor: transitionTest.afterAnchor,
      firstSample: transitionTest.firstSample, secondSample: transitionTest.secondSample,
      beforeTransitions: transitionTest.beforeTransitions, transitions: transitionTest.transitions,
      routeCounters: transitionTest.routeCounters, delta: transitionTest.delta, routeCountDelta: transitionTest.routeCountDelta,
    });
    r.ok('v18 pause→resume 配对：真实 anchor.pause() 后自动恢复，恰好一次 pause/resume（首播不计 resume），当前 paused 元素回到 0',
      transitionTest.afterAnchor && transitionTest.afterAnchor.paused === false
      && transitionTest.delta && transitionTest.delta.pause === 1 && transitionTest.delta.resume === 1
      && transitionTest.transitions.currentlyPaused === 0
      && transitionTest.beforeTransitions.resume === 0
      && transitionTest.transitions.pause === transitionTest.beforeTransitions.pause + 1
      && transitionTest.transitions.resume === transitionTest.beforeTransitions.resume + 1,
      JSON.stringify({ before: transitionTest.beforeAnchor, after: transitionTest.afterAnchor, delta: transitionTest.delta, beforeT: transitionTest.beforeTransitions, afterT: transitionTest.transitions }));
    r.ok('v18 首次暂停/首次恢复/最后异常时间已记录（epoch ms；lastAbnormal 为历史值），两次导出带 sampling 窗口，route 计数对账且暂停期间窗口增量为 0',
      typeof transitionTest.transitions.firstPauseAt === 'number' && typeof transitionTest.transitions.firstResumeAt === 'number'
      && transitionTest.transitions.firstResumeAt >= transitionTest.transitions.firstPauseAt
      && typeof transitionTest.transitions.lastAbnormalAt === 'number' && transitionTest.transitions.lastAbnormalAt >= transitionTest.transitions.firstPauseAt
      && transitionTest.transitions.lastAbnormalReason === 'pause'
      && typeof transitionTest.firstSample?.sequence === 'number' && transitionTest.secondSample?.sequence === transitionTest.firstSample.sequence + 1
      && transitionTest.secondSample?.firstSample === false
      && transitionTest.secondSample?.previousCapturedAt === transitionTest.firstSample?.capturedAt
      && typeof transitionTest.secondSample?.windowMs === 'number' && transitionTest.secondSample.windowMs > 0
      && transitionTest.routeCounters && transitionTest.routeCounters.windowDelta
      && typeof transitionTest.routeCounters.created === 'number' && typeof transitionTest.routeCounters.released === 'number'
      && transitionTest.routeCounters.created - transitionTest.routeCounters.released === transitionTest.routeCounters.active
      && transitionTest.routeCounters.replaced === 0
      && ['created', 'replaced', 'released', 'active'].every(k => typeof transitionTest.routeCounters.windowDelta[k] === 'number' && transitionTest.routeCounters.windowDelta[k] === 0),
      JSON.stringify({ transitions: transitionTest.transitions, firstSample: transitionTest.firstSample, secondSample: transitionTest.secondSample, routeCounters: transitionTest.routeCounters }));

    // ---------- v18: full bundle (RTP + runtime) and real JSON download from the settings UI ----------
    const downloadDir = await mkdtemp(path.join(tmpdir(), 'soundisle-diag-download-'));
    let downloadSetup = 'none';
    let exportUi = null;
    let downloaded = null;
    let downloadName = null;
    try {
      try {
        await page.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true });
        downloadSetup = 'Browser.setDownloadBehavior';
      } catch (browserError) {
        try {
          await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
          downloadSetup = 'Page.setDownloadBehavior';
        } catch (pageError) {
          downloadSetup = `failed: ${browserError.message} | ${pageError.message}`;
        }
      }
      exportUi = await callPageFn(page, async () => {
        const modal = document.getElementById('modal');
        if (!modal.open) document.getElementById('settings').click();
        await __qa.sleep(250);
        const beforeStamp = document.getElementById('audioDiagUpdated')?.textContent || '';
        const beforeText = document.getElementById('audioDiagText')?.textContent || '';
        const direct = await window.soundIsleAudioDebug.diagnosticsFull();
        document.getElementById('audioDiagExport').click();
        let done = false;
        for (let i = 0; i < 120; i++) {
          await __qa.sleep(100);
          const stamp = document.getElementById('audioDiagUpdated')?.textContent || '';
          if (stamp.startsWith('已生成 soundisle-')) { done = true; break; }
        }
        await __qa.sleep(700);
        const btn = document.getElementById('audioDiagExport');
        return {
          direct, beforeStamp, beforeText, done,
          stamp: document.getElementById('audioDiagUpdated')?.textContent || '',
          text: document.getElementById('audioDiagText')?.textContent || '',
          buttonText: btn?.textContent || '', buttonDisabled: !!btn?.disabled,
          toast: document.getElementById('toast')?.textContent || '',
          modalOpen: modal.open,
          errors: __qa.snapshot().errors,
        };
      });
      let files = [];
      for (let i = 0; i < 80; i++) {
        files = (await readdir(downloadDir)).filter(f => /^soundisle-.*\.json$/.test(f));
        if (files.length) break;
        await delay(100);
      }
      if (files.length) {
        downloadName = files.sort().at(-1);
        downloaded = JSON.parse(await readFile(path.join(downloadDir, downloadName), 'utf8'));
      }
    } finally {
      await rm(downloadDir, { recursive: true, force: true }).catch(() => {});
    }

    const direct = exportUi?.direct || {};
    const rtp = direct.rtp || {};
    const runtime = direct.runtime || {};
    const appState = direct.app || {};
    const sumEvents = (appState.routes || []).reduce((acc, route) => {
      for (const k of ['pause', 'playing', 'ended', 'error']) acc[k] += route.elementEvents?.[k] || 0;
      return acc;
    }, { pause: 0, playing: 0, ended: 0, error: 0 });
    r.evidence('v18DiagnosticsExport', {
      downloadSetup, downloadName, downloadBytes: downloaded ? JSON.stringify(downloaded).length : 0,
      direct: {
        schema: direct.schema, kind: direct.kind, version: direct.version, cacheVersion: direct.cacheVersion,
        sampling: direct.sampling, productionTouched: direct.productionTouched, realListening: direct.realListening,
        privacy: direct.privacy, unverified: direct.unverified,
        app: { activeRoutes: appState.activeRoutes, outputState: appState.output?.state, summary: appState.summary?.reason },
        runtime: {
          routeCount: runtime.routeCount, outputContextState: runtime.outputContextState,
          inputContextState: runtime.inputContextState, elementEventTotals: runtime.elementEventTotals,
          elementPauseCount: runtime.elementPauseCount, deviceCount: runtime.devices?.length,
          elementCount: runtime.elements?.length,
          elementTransitions: runtime.elementTransitions, routeCounters: runtime.routeCounters,
          liveTracks: runtime.liveTracks, dormantSendTransceivers: runtime.dormantSendTransceivers,
          deviceLabels: (runtime.devices || []).map(d => d.label),
          routeSignals: runtime.routeSignals,
        },
        rtp: {
          error: rtp.error, inbound: rtp.inbound?.length, outbound: rtp.outbound?.length,
          remoteInbound: rtp.remoteInbound?.length, candidatePairs: rtp.candidatePairs?.length,
          rawUp: rtp.raw?.up?.length, rawDown: rtp.raw?.down?.length,
          sdp: rtp.sdp,
          inboundKeys: rtp.inbound?.[0] ? Object.keys(rtp.inbound[0]) : [],
          outboundKeys: rtp.outbound?.[0] ? Object.keys(rtp.outbound[0]) : [],
        },
      },
      downloaded: downloaded ? {
        schema: downloaded.schema, kind: downloaded.kind, version: downloaded.version,
        generatedAt: downloaded.generatedAt, activeRoutes: downloaded.app?.activeRoutes,
        rtpKeys: Object.keys(downloaded.rtp || {}), textLength: downloaded.diagnosticsText?.length,
        productionTouched: downloaded.productionTouched, realListening: downloaded.realListening,
        unverifiedCount: downloaded.unverified?.length, privacy: downloaded.privacy,
        elementTransitions: downloaded.runtime?.elementTransitions,
        routeCounters: downloaded.runtime?.routeCounters,
        routeAliases: (downloaded.app?.routes || []).map(r => ({ routeId: r.routeId, peerId: r.peerId, trackId: r.track?.id })),
        selfTrackId: downloaded.runtime?.selfTrack?.id,
        inboundTrackIds: (downloaded.rtp?.inbound || []).map(r => r.trackIdentifier),
        rawTrackIds: ['up', 'down'].flatMap(side => (downloaded.rtp?.raw?.[side] || []).filter(r => r.trackIdentifier).map(r => r.trackIdentifier)),
        rawUfrags: ['up', 'down'].flatMap(side => (downloaded.rtp?.raw?.[side] || []).flatMap(r => [r.usernameFragment, r.iceLocalUsernameFragment, r.iceRemoteUsernameFragment].filter(Boolean))),
      } : null,
      ui: {
        done: exportUi?.done, stamp: exportUi?.stamp, toast: exportUi?.toast,
        buttonText: exportUi?.buttonText, buttonDisabled: exportUi?.buttonDisabled,
        beforeStamp: exportUi?.beforeStamp, textLength: exportUi?.text?.length,
      },
    });
    r.ok('v18 诊断导出：真实浏览器中点击 #audioDiagExport 后生成并下载 JSON 文件',
      downloadSetup !== 'none' && !downloadSetup.startsWith('failed') && exportUi?.done === true && !!downloaded && /^soundisle-web-v18-schema3-diagnostics-\d{8}-\d{6}\.json$/.test(downloadName || ''),
      JSON.stringify({ downloadSetup, downloadName, done: exportUi?.done, hasDownloaded: !!downloaded }));
    r.ok('v18 bundle 元数据：schema=3、kind=soundisle-web-audio-diagnostics、版本与缓存一致',
      direct.schema === 3 && direct.kind === 'soundisle-web-audio-diagnostics' && direct.version === 'web-v18-schema3' && direct.cacheVersion === '20270101-schema3' && downloaded?.schema === 3 && downloaded?.kind === 'soundisle-web-audio-diagnostics' && downloaded?.version === 'web-v18-schema3',
      JSON.stringify({ schema: direct.schema, kind: direct.kind, version: direct.version, cache: direct.cacheVersion, downloadedKind: downloaded?.kind }));
    r.ok('v18 诊断带 AudioContext/route/audio 元素暂停统计：输入输出状态、routeCount 与 app.activeRoutes 一致、pause 计数可复算',
      runtime.outputContextState === 'running' && runtime.routeCount === appState.activeRoutes && runtime.routeCount >= 1
      && Object.prototype.hasOwnProperty.call(runtime, 'inputContextState')
      && JSON.stringify(runtime.elementEventTotals) === JSON.stringify(sumEvents)
      && runtime.elementPauseCount === sumEvents.pause
      && Object.prototype.hasOwnProperty.call(runtime, 'elementPauseCount'),
      JSON.stringify({ output: runtime.outputContextState, input: runtime.inputContextState, runtimeRouteCount: runtime.routeCount, appRoutes: appState.activeRoutes, elementEvents: runtime.elementEventTotals, sumEvents }));
    r.ok('v18 诊断从现有 route AnalyserNode 只读测到本机路由信号（不新建 Source/不改音频图），并写入 runtime.routeSignals 与文本',
      Array.isArray(runtime.routeSignals) && runtime.routeSignals.length === runtime.routeCount
      && runtime.routeSignals.every(s => s && typeof s.rms === 'number' && typeof s.peak === 'number' && s.peerName && (s.speaking === true || s.speaking === false))
      && runtime.routeSignals.some(s => s.rms > 0.005)
      && exportUi?.text.includes('本机路由实测信号（复用现有 AnalyserNode；非 RTP audioLevel）')
      && /\[mic\] 成员\d+ · RMS=/.test(exportUi?.text || '')
      && runtime.routeSignals.every(s => /^成员\d+$/.test(s.peerName || '')),
      JSON.stringify({ routeSignals: runtime.routeSignals, hasLine: exportUi?.text.includes('本机路由实测信号') }));
    const rawCandidates = [...(rtp.raw?.down || []), ...(rtp.raw?.up || [])].filter(row => row.type === 'local-candidate' || row.type === 'remote-candidate');
    const rawAllRows = [...(rtp.raw?.down || []), ...(rtp.raw?.up || [])];
    const rawTrackRows = rawAllRows.filter(row => row.trackIdentifier != null);
    const rawUfragValues = rawAllRows.flatMap(row => [row.usernameFragment, row.iceLocalUsernameFragment, row.iceRemoteUsernameFragment].filter(Boolean));
    const downloadedJson = JSON.stringify(downloaded || {});
    r.ok('v18 schema 3 范围与隐私脱敏：productionTouched=false、realListening=false、unverified/privacy 完整；无真实昵称、设备ID、IP、本地路径、peer 派生 track ID 或 ICE ufrag',
      direct.productionTouched === false && direct.realListening === false
      && Array.isArray(direct.unverified) && direct.unverified.length >= 3 && direct.unverified.every(u => u.id && u.area && u.reason)
      && direct.privacy?.sanitized === true
      && (runtime.devices || []).every(d => /^(输入|输出)设备\d+$/.test(d.label || '') && (!d.deviceId || d.deviceId === '<redacted-device-id>') && (!d.groupId || d.groupId === '<redacted-device-id>'))
      && (appState.routes || []).every(r => /^成员\d+$/.test(r.peerName || '') && /^成员\d+-/.test(r.id || '') && /^成员\d+$/.test(r.peerId || ''))
      && (appState.routes || []).every(r => /^track-\d+$/.test(r.track?.id || ''))
      && (runtime.peers || []).every(p => /^成员\d+$/.test(p.name || '') && /^成员\d+$/.test(p.peerId || ''))
      && (runtime.elements || []).every(e => (e.trackIds || []).every(id => /^track-\d+$/.test(id)))
      && (!runtime.selfTrack?.id || /^track-\d+$/.test(runtime.selfTrack.id))
      && (rtp.inbound || []).every(row => /^track-\d+$/.test(row.trackIdentifier || ''))
      && rawTrackRows.every(row => /^track-\d+$/.test(row.trackIdentifier))
      && rawUfragValues.every(v => v === '<redacted-ice-ufrag>')
      && !/[0-9A-Fa-f]{8,}-(?:mic|sound|screen)/.test(downloadedJson)
      && !/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(downloadedJson)
      && rawCandidates.every(row => (!row.address || row.address === '<redacted-ip>') && (!row.ip || row.ip === '<redacted-ip>') && (!row.relatedAddress || row.relatedAddress === '<redacted-ip>'))
      && !downloadedJson.includes('QA诊断') && !(exportUi?.text || '').includes('QA诊断')
      && !/[A-Za-z]:\\|\/Users\/|\/home\/|\/tmp\//.test(downloadedJson)
      && !/(?:token|password|privateKey|roomCode|inviteToken)/i.test(Object.keys(downloaded || {}).join(',')),
      JSON.stringify({ scope: { productionTouched: direct.productionTouched, realListening: direct.realListening, unverified: direct.unverified?.map(u => u.id), privacy: direct.privacy }, devices: runtime.devices?.map(d => d.label), routes: appState.routes?.map(r => `${r.id}/${r.peerName}/${r.track?.id}`), rawTrackRows: rawTrackRows.slice(0, 4).map(r => r.trackIdentifier), rawUfragCount: rawUfragValues.length, rawCandidates: rawCandidates.slice(0, 2).map(r => ({ address: r.address, ip: r.ip })) }));
    r.ok('v18 RTP 采集返回入站/出站/远端报告/候选对/原始 stats 结构且无读取错误',
      rtp.error === null && Array.isArray(rtp.inbound) && Array.isArray(rtp.outbound) && Array.isArray(rtp.remoteInbound)
      && Array.isArray(rtp.candidatePairs) && Array.isArray(rtp.codecs)
      && Array.isArray(rtp.raw?.up) && Array.isArray(rtp.raw?.down),
      JSON.stringify({ error: rtp.error, keys: Object.keys(rtp), rawUp: rtp.raw?.up?.length, rawDown: rtp.raw?.down?.length }));
    const inboundKeys = ['packetsReceived', 'packetsLost', 'bytesReceived', 'jitter', 'jitterMs', 'jitterBufferDelay', 'jitterBufferEmittedCount', 'jitterBufferDelayAvgMs', 'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'audioLevel', 'windowDelta'];
    const outboundKeys = ['packetsSent', 'bytesSent', 'retransmittedPacketsSent', 'nackCount', 'targetBitrate', 'windowDelta'];
    r.ok('v18 RTP 行包含约定指标键（若本环境无对应 RTP 流则记录为空数组，真实入站由真实 SFU E2E 覆盖）',
      (rtp.inbound || []).every(row => inboundKeys.every(k => Object.prototype.hasOwnProperty.call(row, k)))
      && (rtp.outbound || []).every(row => outboundKeys.every(k => Object.prototype.hasOwnProperty.call(row, k)))
      && (downloaded?.rtp?.error === null),
      JSON.stringify({ inbound: rtp.inbound?.length, outbound: rtp.outbound?.length, inboundKeys: rtp.inbound?.[0] ? Object.keys(rtp.inbound[0]) : [], outboundKeys: rtp.outbound?.[0] ? Object.keys(rtp.outbound[0]) : [] }));
    // This harness has no SFU answer, so real RTP rows are expected only in the
    // real-SFU E2E. Here the text must still carry the base diagnostics, the
    // RTP section, and the AudioContext/route/pause summary; when rows exist we
    // also require every metric label in the formatted text.
    const hasRtpRows = (rtp.inbound?.length || 0) + (rtp.outbound?.length || 0) > 0;
    const rtpTextLabels = ['packetsLost=', 'jitter=', 'jitterBufferDelay=', 'concealedSamples=', 'audioLevel=', 'bytesReceived=', 'bytesSent='];
    r.ok('v18 导出的 UI 文本含基础诊断 + RTP 关键摘要（AudioContext/route/pause；本无 SFU 环境无 RTP 行，指标标签由静态测试与真实 SFU E2E 覆盖）',
      exportUi?.text.includes('SoundIsle 远端音频诊断 · 网页音频诊断版 v18-schema3')
      && exportUi?.text.includes('===== WebRTC 音频 RTP 统计')
      && exportUi?.text.includes('关键摘要: AudioContext 输出=running')
      && exportUi?.text.includes('route 数量=' + appState.activeRoutes)
      && exportUi?.text.includes('audio 元素事件 pause/playing/ended/error=' + `${sumEvents.pause}/${sumEvents.playing}/${sumEvents.ended}/${sumEvents.error}`)
      && exportUi?.text.includes('入站音频（远端 → 本机）')
      && exportUi?.text.includes('出站音频（本机 → 远端）')
      && exportUi?.text.includes('本机路由实测信号（复用现有 AnalyserNode；非 RTP audioLevel）')
      && exportUi?.text.includes('诊断范围: schema=3 · productionTouched=false · realListening=false · 已脱敏=true')
      && exportUi?.text.includes('元素暂停/恢复配对: pause=')
      && exportUi?.text.includes('route 计数: 创建=')
      && exportUi?.text.includes('未验证范围（本诊断不代表以下项目已验收）')
      && (!hasRtpRows || rtpTextLabels.every(k => exportUi?.text.includes(k))),
      JSON.stringify({ stamp: exportUi?.stamp, hasRtp: exportUi?.text.includes('===== WebRTC 音频 RTP 统计'), hasRtpRows, inbound: rtp.inbound?.length || 0, outbound: rtp.outbound?.length || 0, tail: exportUi?.text.slice(-500) }));
    r.ok('v18 导出完成后按钮恢复、toast 含隐私提示，已下载 JSON 包含完整 bundle',
      exportUi?.buttonText === '导出诊断' && exportUi?.buttonDisabled === false
      && /声音诊断已生成/.test(exportUi?.toast || '') && exportUi?.toast.includes('已脱敏') && exportUi?.toast.includes('仅发给项目团队')
      && downloaded?.diagnosticsText?.startsWith('SoundIsle 远端音频诊断')
      && downloaded?.diagnosticsText?.includes('===== WebRTC 音频 RTP 统计')
      && downloaded?.diagnosticsText?.includes('关键摘要:')
      && downloaded?.app?.activeRoutes === appState.activeRoutes
      && downloaded?.runtime?.routeCount === runtime.routeCount
      && typeof downloaded?.generatedAt === 'number' && downloaded?.generatedAt >= (direct.generatedAt || 0),
      JSON.stringify({ buttonText: exportUi?.buttonText, disabled: exportUi?.buttonDisabled, toast: exportUi?.toast, downloadedTextLength: downloaded?.diagnosticsText?.length }));
    r.equal('v18 导出流程无新增页面错误', (exportUi?.errors || []).length, 0);

    r.note('play NotAllowedError、track mute/unmute 为注入/合成事件；track.stop() 与 outputCtx.suspend() 是真实浏览器 API；output-suspended 的纯分类通过临时阻塞 outputCtx.resume 并抑制 armAudioUnlock 观察，随后恢复并验证自愈。');
    r.note('元素 muted：常驻 muted 锚点是新架构的设计状态，浏览器运行路径不会触发 element-muted；本组在真实 Chrome 中调用应用纯分类函数验证该分支存在，并验证正常锚点不被误报。');
    r.note('v18 导出：本组真实点击导出按钮、经 Chrome 下载落盘并解析 schema 3 JSON；无 SFU 应答，因此真实入站 RTP 指标（packetsLost/jitter/jitterBufferDelay/concealedSamples/audioLevel/bytesReceived）由 scripts/e2e/five-client-sfu.mjs 在本地真实 SFU 上覆盖。导出文件已脱敏：不含昵称、peer/设备标识、IP、本地路径、token、房间码、密码、私钥或原始音频；仅发项目团队。');
    r.note('未验证：真实自动播放策略（本验收 Chrome 启用 --autoplay-policy=no-user-gesture-required，NotAllowedError 由故障注入产生）、真实设备中断/蓝牙断开导致的 outputCtx interrupted。');
  },
};
