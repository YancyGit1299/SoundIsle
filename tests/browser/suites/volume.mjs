// 2) Volume 0-200% and independent voice/shared-sound mute, measured at the real route gain.
export default {
  id: 'volume',
  title: '音量 0–200% 与独立静音：成员语音/共享声音各自音量、共享静音按钮、deaf、成员静音分类（真实 GainNode + Analyser RMS + diag）',
  tags: [
    '真实 Chrome 中执行（真实 app.js 页面、成员音量/共享音量/静音按钮/#deaf 的真实 UI 事件、真实 GainNode 与 Analyser RMS）',
    '合成音频（oscillator→MediaStreamDestination 合成语音/共享声音）',
    '页面内 attach/receive 注入 + 清除 15s 媒体 watchdog（无 SFU）；无故障注入',
  ],
  async run(ctx) {
    const { recorder: r, callPageFn, delay } = ctx;
    const page = await ctx.openAppPage({ join: true });

    const attached = await callPageFn(page, async () => {
      const voice = await __qa.attachTone('qa-voice', 'mic', { freq: 330, amp: 0.02, peer: { name: 'QA语音' } });
      const sound = await __qa.attachTone('qa-share', 'sound', { freq: 550, amp: 0.02, peer: { name: 'QA共享', screen: true, sound: true, mic: false } });
      watch('qa-share'); // real "观看共享" state so the shared-sound UI (button + range) is mounted
      return { voice, sound };
    });
    const ids = [attached.voice.trackId, attached.sound.trackId];
    await ctx.waitForPage(page, () => {
      const d = audioDiagnostics();
      return d.activeRoutes === 2 && d.output.state === 'running' && d.routes.every(x => x.anchorPaused === false && x.currentTime > 0.2) &&
        !!document.querySelector('#shares input.shareVolume');
    }, { timeoutMs: 12000, label: 'routes + shared sound UI ready' });
    const taps = await callPageFn(page, tapIds => tapIds.map(id => __qa.tapTrack(id)), ids);
    r.ok('两条路由 GainNode 探针就绪', taps.every(t => t.ok), JSON.stringify(taps));
    await delay(350);
    const baseline = await callPageFn(page, async tapIds => {
      const d = audioDiagnostics();
      const rms = await __qa.measureTracks(tapIds, 450);
      const rv = d.routes.find(x => x.peerId === 'qa-voice'), rs = d.routes.find(x => x.peerId === 'qa-share');
      return {
        rms, summary: d.summary.reason,
        voice: { gain: rv.gainNodeValue, targetGain: rv.targetGain, anchorMuted: rv.anchorMuted, volume: rv.volume },
        sound: { gain: rs.gainNodeValue, targetGain: rs.targetGain, anchorMuted: rs.anchorMuted, volume: rs.volume },
        memberRange: !!document.querySelector('#people input[type=range][title^="成员语音音量"]'),
        shareRange: (() => { const x = document.querySelector('#shares input.shareVolume'); return x ? { found: true, min: x.min, max: x.max, value: x.value } : { found: false }; })(),
      };
    }, ids);
    r.evidence('baseline', baseline);
    const baseVoice = baseline.rms[0].rms, baseSound = baseline.rms[1].rms;
    r.above('基线：语音 RMS > 0.01（amp 0.02 → 期望 ≈0.0141）', baseVoice, 0.01, `rms=${baseVoice}`);
    r.above('基线：共享声音 RMS > 0.01', baseSound, 0.01, `rms=${baseSound}`);
    r.ok('基线：两条路由 GainNode≈1、targetGain=1、a.volume=1、锚点 muted=true', baseline.voice.gain < 1.03 && baseline.sound.gain < 1.03 && baseline.voice.anchorMuted === true && baseline.sound.anchorMuted === true && baseline.voice.volume === 1 && baseline.sound.volume === 1, JSON.stringify(baseline.voice));

    // ---- Member voice volume through the real UI range (100 -> 200 -> 0 -> 100) ----
    const member = await callPageFn(page, async ([voiceId, soundId]) => {
      const row = [...document.querySelectorAll('#people .person')].find(x => x.textContent.includes('QA语音'));
      const button = row?.querySelector('button[title="调整成员音量"]');
      if (!button) return { error: 'member volume button not found' };
      button.click();
      let range = document.querySelector('#people input[type=range][title^="成员语音音量"]');
      if (!range) return { error: 'member volume range not created' };
      const meta = { range: true, min: range.min, max: range.max };
      const results = [];
      for (const value of [200, 0, 100]) {
        range.value = String(value);
        range.dispatchEvent(new Event('input', { bubbles: true }));
        await __qa.sleep(430);
        const d = audioDiagnostics();
        const rv = d.routes.find(x => x.peerId === 'qa-voice');
        const rs = d.routes.find(x => x.peerId === 'qa-share');
        const rms = await __qa.measureTracks([voiceId, soundId], 360);
        results.push({
          value, level: rv.level, targetGain: rv.targetGain, gainNodeValue: rv.gainNodeValue, reason: rv.reason,
          muteReason: rv.muteReason, anchorMuted: rv.anchorMuted, anchorVolume: rv.volume, rms: rms[0].rms,
          soundGain: rs.gainNodeValue, soundRms: rms[1].rms, soundTargetGain: rs.targetGain,
        });
      }
      return { meta, results };
    }, [ids[0], ids[1]]);
    r.evidence('memberVolume', member);
    r.ok('成员音量滑杆由真实“调整成员音量”按钮创建，范围 0–200', member.meta?.min === '0' && member.meta?.max === '200', JSON.stringify(member.meta || member.error));
    const m200 = member.results.find(x => x.value === 200), m0 = member.results.find(x => x.value === 0), m100 = member.results.find(x => x.value === 100);
    r.ok('成员音量 200%：level=2、targetGain=2、GainNode≈2（实测诊断值）', m200.level === 2 && m200.targetGain === 2 && Math.abs(m200.gainNodeValue - 2) < 0.08, JSON.stringify({ gain: m200.gainNodeValue, targetGain: m200.targetGain }));
    r.between('成员音量 200%：语音 RMS 约为基线 2 倍（真实信号，1.7–2.3×）', m200.rms / baseVoice, 1.7, 2.3, `${baseVoice.toFixed(4)}→${m200.rms.toFixed(4)}`);
    r.near('成员音量 200% 不影响共享声音音量（sound Gain≈1、RMS≈基线）', m200.soundGain, 1, 0.05, `soundGain=${m200.soundGain}`);
    r.between('成员音量 200% 时共享声音 RMS 仍≈基线（0.8–1.2×）', m200.soundRms / baseSound, 0.8, 1.2, `${baseSound.toFixed(4)}→${m200.soundRms.toFixed(4)}`);
    r.ok('成员音量 0%：targetGain=0、GainNode≈0、语音 RMS≈0（物理静音）', m0.level === 0 && m0.targetGain === 0 && m0.gainNodeValue < 0.03 && m0.rms < 0.001, JSON.stringify({ gain: m0.gainNodeValue, rms: m0.rms, targetGain: m0.targetGain, reason: m0.reason }));
    r.above('成员音量 0% 时共享声音仍 > 0.01（互不影响）', m0.soundRms, 0.01, `soundRms=${m0.soundRms}`);
    r.ok('成员音量回到 100%：targetGain=1、GainNode≈1、语音 RMS≈基线', m100.targetGain === 1 && Math.abs(m100.gainNodeValue - 1) < 0.05 && m100.rms / baseVoice > 0.8 && m100.rms / baseVoice < 1.2, JSON.stringify({ gain: m100.gainNodeValue, ratio: m100.rms / baseVoice }));
    r.ok('成员音量变化全程 a.volume=1、锚点 muted=true（不用元素音量）', member.results.every(x => x.anchorMuted === true && x.anchorVolume === 1));
    r.note('成员音量 0% 时应用以 targetGain=0 物理静音，但 reason 仍为 ok（muteReason 为空）；静音分类（deaf/share-muted/member-muted）另行验证。');

    // ---- Shared sound volume via real range, then independent mute via real sound button ----
    const shared = await callPageFn(page, async ([voiceId, soundId]) => {
      const shareRange = document.querySelector('#shares input.shareVolume');
      if (!shareRange) return { error: 'share volume range not found' };
      const meta = { range: true, min: shareRange.min, max: shareRange.max };
      const volumes = [];
      for (const value of [50, 200, 100]) {
        shareRange.value = String(value);
        shareRange.dispatchEvent(new Event('input', { bubbles: true }));
        await __qa.sleep(430);
        const d = audioDiagnostics();
        const rs = d.routes.find(x => x.peerId === 'qa-share');
        const rv = d.routes.find(x => x.peerId === 'qa-voice');
        const rms = await __qa.measureTracks([voiceId, soundId], 360);
        volumes.push({
          value, level: rs.level, targetGain: rs.targetGain, gainNodeValue: rs.gainNodeValue, reason: rs.reason,
          anchorMuted: rs.anchorMuted, volume: rs.volume, soundRms: rms[1].rms, voiceGain: rv.gainNodeValue, voiceRms: rms[0].rms,
        });
      }
      // independent state: voice 200%, sound 50%
      let memberRange = document.querySelector('#people input[type=range][title^="成员语音音量"]');
      if (!memberRange) {
        const row = [...document.querySelectorAll('#people .person')].find(x => x.textContent.includes('QA语音'));
        row.querySelector('button[title="调整成员音量"]').click();
        memberRange = document.querySelector('#people input[type=range][title^="成员语音音量"]');
      }
      memberRange.value = '200'; memberRange.dispatchEvent(new Event('input', { bubbles: true }));
      shareRange.value = '50'; shareRange.dispatchEvent(new Event('input', { bubbles: true }));
      await __qa.sleep(450);
      const snap = async () => {
        const d = audioDiagnostics();
        const rv = d.routes.find(x => x.peerId === 'qa-voice'), rs = d.routes.find(x => x.peerId === 'qa-share');
        const rms = await __qa.measureTracks([voiceId, soundId], 360);
        return {
          summary: d.summary.reason, shares: d.deaf,
          voice: { level: rv.level, targetGain: rv.targetGain, gainNodeValue: rv.gainNodeValue, reason: rv.reason, muteReason: rv.muteReason, muteReasons: rv.muteReasons, effectiveMuted: rv.effectiveMuted, anchorMuted: rv.anchorMuted, anchorPaused: rv.anchorPaused, volume: rv.volume, rms: rms[0].rms },
          sound: { level: rs.level, targetGain: rs.targetGain, gainNodeValue: rs.gainNodeValue, reason: rs.reason, muteReason: rs.muteReason, muteReasons: rs.muteReasons, effectiveMuted: rs.effectiveMuted, shareMuted: rs.shareMuted, anchorMuted: rs.anchorMuted, anchorPaused: rs.anchorPaused, volume: rs.volume, rms: rms[1].rms },
          button: { text: peers.get('qa-share').share.soundButton.textContent, title: peers.get('qa-share').share.soundButton.title, shareMuted: peers.get('qa-share').share.soundMuted },
        };
      };
      const independent = await snap();
      const button = peers.get('qa-share').share.soundButton;
      button.click();
      await __qa.sleep(480);
      const muted = await snap();
      const ui = await __qa.readDiagUi();
      button.click();
      await __qa.sleep(500);
      const unmuted = await snap();
      return { meta, volumes, independent, muted, unmuted, uiText: ui.text };
    }, [ids[0], ids[1]]);
    r.evidence('sharedSound', { meta: shared.meta, volumes: shared.volumes, independent: shared.independent, muted: shared.muted, unmuted: shared.unmuted });
    r.ok('共享音量滑杆范围 0–200', shared.meta?.min === '0' && shared.meta?.max === '200', JSON.stringify(shared.meta));
    const s50 = shared.volumes.find(x => x.value === 50), s200 = shared.volumes.find(x => x.value === 200), s100 = shared.volumes.find(x => x.value === 100);
    r.ok('共享音量 50%：level=.5、targetGain=.5、GainNode≈.5', s50.level === 0.5 && s50.targetGain === 0.5 && Math.abs(s50.gainNodeValue - 0.5) < 0.04, JSON.stringify({ gain: s50.gainNodeValue }));
    r.between('共享音量 50%：共享声音 RMS 约为基线 0.5 倍（0.42–0.58×）', s50.soundRms / baseSound, 0.42, 0.58, `${baseSound.toFixed(4)}→${s50.soundRms.toFixed(4)}`);
    r.between('共享音量 50% 不影响语音音量（voice Gain≈1、RMS≈基线）', s50.voiceGain, 0.95, 1.05, `voiceGain=${s50.voiceGain}`);
    r.ok('共享音量 200%：targetGain=2、GainNode≈2', s200.targetGain === 2 && Math.abs(s200.gainNodeValue - 2) < 0.08, JSON.stringify({ gain: s200.gainNodeValue }));
    r.between('共享音量 200%：共享声音 RMS 约为基线 2 倍（1.75–2.25×）', s200.soundRms / baseSound, 1.75, 2.25, `${baseSound.toFixed(4)}→${s200.soundRms.toFixed(4)}`);
    r.ok('共享音量回到 100%：GainNode≈1、RMS≈基线', Math.abs(s100.gainNodeValue - 1) < 0.05 && s100.soundRms / baseSound > 0.8 && s100.soundRms / baseSound < 1.2);
    const ind = shared.independent;
    r.ok('独立电平：语音 200% Gain≈2 且共享 50% Gain≈.5 同时成立', Math.abs(ind.voice.gainNodeValue - 2) < 0.08 && Math.abs(ind.sound.gainNodeValue - 0.5) < 0.04, JSON.stringify({ voice: ind.voice.gainNodeValue, sound: ind.sound.gainNodeValue }));
    r.between('独立电平：语音 RMS 约 2× 基线', ind.voice.rms / baseVoice, 1.7, 2.3, `${baseVoice.toFixed(4)}→${ind.voice.rms.toFixed(4)}`);
    r.between('独立电平：共享声音 RMS 约 0.5× 基线', ind.sound.rms / baseSound, 0.42, 0.58, `${baseSound.toFixed(4)}→${ind.sound.rms.toFixed(4)}`);
    const muted = shared.muted;
    r.ok('点击共享静音按钮：sound targetGain=0、GainNode≈0、RMS≈0', muted.sound.targetGain === 0 && muted.sound.gainNodeValue < 0.03 && muted.sound.rms < 0.0008, JSON.stringify({ gain: muted.sound.gainNodeValue, rms: muted.sound.rms }));
    r.ok('共享静音分类：shareMuted=true、muteReason=share-muted、effectiveMuted=true、reasons 含 share-muted',
      muted.sound.shareMuted === true && muted.sound.muteReason === 'share-muted' && muted.sound.effectiveMuted === true && muted.sound.muteReasons.includes('share-muted') && muted.sound.reason === 'share-muted',
      JSON.stringify({ muteReason: muted.sound.muteReason, reasons: muted.sound.muteReasons, reason: muted.sound.reason }));
    r.equal('共享静音时总体结论=share-muted', muted.summary, 'share-muted');
    r.ok('共享静音不影响成员语音：voice targetGain=2、GainNode≈2、RMS > 0.02、reason=ok', muted.voice.targetGain === 2 && Math.abs(muted.voice.gainNodeValue - 2) < 0.08 && muted.voice.rms > 0.02 && muted.voice.reason === 'ok', JSON.stringify({ gain: muted.voice.gainNodeValue, rms: muted.voice.rms, reason: muted.voice.reason }));
    r.ok('共享静音时按钮变为“开启共享声音”，两锚点仍 muted=true、volume=1、paused=false',
      muted.button.shareMuted === true && muted.button.text.includes('开启共享声音') && muted.sound.anchorMuted === true && muted.sound.anchorPaused === false && muted.sound.volume === 1 && muted.voice.anchorMuted === true && muted.voice.anchorPaused === false,
      JSON.stringify(muted.button));
    r.include('诊断 UI 展示共享静音结论（share-muted / 共享声音已静音）', shared.uiText, 'share-muted');
    r.include('诊断 UI 展示共享静音中文结论', shared.uiText, '共享声音已静音');
    r.ok('取消共享静音后：sound targetGain=.5、GainNode≈.5、RMS 恢复≈0.5× 基线、结论 ok、按钮恢复', shared.unmuted.sound.targetGain === 0.5 && Math.abs(shared.unmuted.sound.gainNodeValue - 0.5) < 0.05 && shared.unmuted.sound.rms / baseSound > 0.42 && shared.unmuted.sound.rms / baseSound < 0.58 && shared.unmuted.summary === 'ok' && shared.unmuted.sound.reason === 'ok' && shared.unmuted.button.shareMuted === false, JSON.stringify({ gain: shared.unmuted.sound.gainNodeValue, ratio: shared.unmuted.sound.rms / baseSound, summary: shared.unmuted.summary }));

    // ---- Global deaf + member-muted classification ----
    const globalMute = await callPageFn(page, async ([voiceId, soundId]) => {
      const deafBtn = document.getElementById('deaf');
      const snapshot = async () => {
        const d = audioDiagnostics();
        const rv = d.routes.find(x => x.peerId === 'qa-voice'), rs = d.routes.find(x => x.peerId === 'qa-share');
        const rms = await __qa.measureTracks([voiceId, soundId], 380);
        const pick = r => ({ level: r.level, targetGain: r.targetGain, gainNodeValue: r.gainNodeValue, reason: r.reason, reasons: r.reasons, muteReason: r.muteReason, muteReasons: r.muteReasons, effectiveMuted: r.effectiveMuted, userMuted: r.userMuted, userDeafened: r.userDeafened, memberMuted: r.memberMuted, shareMuted: r.shareMuted, anchorMuted: r.anchorMuted, anchorPaused: r.anchorPaused, volume: r.volume, rms: r === rv ? rms[0].rms : rms[1].rms, currentTime: r.currentTime });
        return { summary: d.summary.reason, deaf: d.deaf, userMuted: d.userMuted, unlockRequired: d.unlockRequired, voice: pick(rv), sound: pick(rs) };
      };
      const before = await snapshot();
      deafBtn.click();
      await __qa.sleep(520);
      const during = await snapshot();
      const anchorsDuring = __qa.audioElements();
      const uiDuring = await __qa.readDiagUi();
      deafBtn.click();
      await __qa.sleep(560);
      const restored = await snapshot();
      // peer mic state -> member-muted classification (real `state` message path)
      receive({ t: 'state', info: { id: 'qa-voice', avatar: 0, name: 'QA语音', ch: 0, mic: false, screen: false, sound: false, ptt: false, deaf: false } });
      await __qa.sleep(280);
      const memberMuted = await snapshot();
      const uiMember = await __qa.readDiagUi();
      receive({ t: 'state', info: { id: 'qa-voice', avatar: 0, name: 'QA语音', ch: 0, mic: true, screen: false, sound: false, ptt: false, deaf: false } });
      await __qa.sleep(280);
      const restored2 = await snapshot();
      return {
        before, during, restored, memberMuted, restored2,
        anchorsDuring: anchorsDuring.map(a => ({ paused: a.paused, muted: a.muted, volume: a.volume, currentTime: a.currentTime, connected: a.connected })),
        uiDuring: uiDuring.text, uiMember: uiMember.text, errors: __qa.snapshot().errors,
      };
    }, [ids[0], ids[1]]);
    r.evidence('globalMute', { before: globalMute.before, during: globalMute.during, restored: globalMute.restored, memberMuted: globalMute.memberMuted, restored2: globalMute.restored2 });
    const during = globalMute.during;
    r.ok('点击 #deaf：语音/共享 targetGain 均=0、GainNode≈0、RMS≈0', during.voice.targetGain === 0 && during.sound.targetGain === 0 && during.voice.gainNodeValue < 0.03 && during.sound.gainNodeValue < 0.03 && during.voice.rms < 0.0008 && during.sound.rms < 0.0008, JSON.stringify({ vg: during.voice.gainNodeValue, sg: during.sound.gainNodeValue, vr: during.voice.rms, sr: during.sound.rms }));
    r.ok('deaf 分类：userMuted=true、muteReason=deaf、reasons 含 user-deafened、reason=user-deafened', during.voice.muteReason === 'deaf' && during.voice.reasons.includes('user-deafened') && during.voice.reason === 'user-deafened' && during.sound.reason === 'user-deafened' && during.userMuted === true && during.deaf === true, JSON.stringify({ voice: during.voice.reason, sound: during.sound.reason, mute: during.voice.muteReason }));
    r.equal('deaf 时总体结论=user-deafened', during.summary, 'user-deafened');
    r.ok('deaf 时锚点仍恒 muted=true、volume=1、paused=false（解码器保持运行）', globalMute.anchorsDuring.length === 2 && globalMute.anchorsDuring.every(a => a.muted === true && a.volume === 1 && a.paused === false && a.connected === true), JSON.stringify(globalMute.anchorsDuring));
    r.include('诊断 UI 展示用户静音结论（user-deafened）', globalMute.uiDuring, 'user-deafened');
    r.include('诊断 UI 展示“用户已关闭声音”', globalMute.uiDuring, '用户已关闭声音');
    r.ok('再次点击 #deaf 恢复：targetGain 恢复为语音 2 / 共享 .5，GainNode 恢复，RMS 回升，结论 ok', globalMute.restored.voice.targetGain === 2 && globalMute.restored.sound.targetGain === 0.5 && Math.abs(globalMute.restored.voice.gainNodeValue - 2) < 0.08 && Math.abs(globalMute.restored.sound.gainNodeValue - 0.5) < 0.05 && globalMute.restored.voice.rms / baseVoice > 1.7 && globalMute.restored.sound.rms / baseSound > 0.42 && globalMute.restored.summary === 'ok', JSON.stringify({ v: globalMute.restored.voice, s: globalMute.restored.sound }));
    const mm = globalMute.memberMuted;
    r.ok('成员静音分类：voice memberMuted=true、reason=member-muted、targetGain 仍=2、GainNode≈2、声音仍在（RMS>0.02）', mm.voice.memberMuted === true && mm.voice.reason === 'member-muted' && mm.voice.reasons.includes('member-muted') && mm.voice.targetGain === 2 && Math.abs(mm.voice.gainNodeValue - 2) < 0.08 && mm.voice.rms > 0.02, JSON.stringify({ reason: mm.voice.reason, targetGain: mm.voice.targetGain, gain: mm.voice.gainNodeValue, rms: mm.voice.rms }));
    r.ok('成员静音不影响共享声音（sound reason=ok、targetGain=.5、RMS≈0.5× 基线）', mm.sound.reason === 'ok' && mm.sound.targetGain === 0.5 && mm.sound.rms / baseSound > 0.42 && mm.sound.rms / baseSound < 0.58, JSON.stringify({ reason: mm.sound.reason, rms: mm.sound.rms }));
    r.equal('成员静音时总体结论=member-muted', mm.summary, 'member-muted');
    r.include('诊断 UI 展示成员静音结论（member-muted）', globalMute.uiMember, 'member-muted');
    r.include('诊断 UI 展示“成员已静音麦克风”', globalMute.uiMember, '成员已静音麦克风');
    r.ok('成员恢复 mic=true 后：结论回到 ok、targetGain 仍=2、GainNode≈2、无未捕获错误', globalMute.restored2.summary === 'ok' && globalMute.restored2.voice.reason === 'ok' && globalMute.restored2.voice.targetGain === 2 && Math.abs(globalMute.restored2.voice.gainNodeValue - 2) < 0.08 && (globalMute.errors || []).length === 0, JSON.stringify({ summary: globalMute.restored2.summary, voice: globalMute.restored2.voice.reason, errors: globalMute.errors }));

    r.note('所有成员/共享声音均为合成音轨；静音/音量通过真实页面 UI 事件或真实 state 消息触发，测量点为真实路由 GainNode 后的 AnalyserNode 与 audioDiagnostics()/audioRouteStats()。');
    r.note('共享静音按钮与共享音量滑杆只在“观看共享”状态下挂载；本组调用应用自身的 watch() 进入真实观看状态，再点击真实按钮/滑杆。');
  },
};
