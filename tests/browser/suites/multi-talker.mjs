// Real-browser clipping check: 8 high-level synthetic remote voices, each amp
// 0.30-0.34 and member volume 200% (route gain 2), simultaneous. QA AnalyserNodes
// tap the master bus input and the DynamicsCompressor output via silent zero-gain
// branches to destination (app routing untouched).
export default {
  id: 'multi-talker',
  title: '8 路高电平合成远端语音同时播放（amp 0.30–0.34、成员音量 200%）：master limiter 输出峰值<1.0、限幅显著介入、RMS>0.02 可听（真实 Analyser 接 bus 与 limiter 输出）',
  tags: [
    '真实 Chrome 中执行（真实 app.js 多路路由/共享 bus/DynamicsCompressor、真实 AnalyserNode 同时采样 bus 输入与 limiter 输出）',
    '合成音频（8 条不同频率、高电平 oscillator→MediaStreamDestination 远端音轨）',
    '页面内 attachTone/setAudioGain + 清除 15s 媒体 watchdog（无 SFU）；无故障注入',
  ],
  async run(ctx) {
    const { recorder: r, callPageFn, delay } = ctx;
    const page = await ctx.openAppPage({ join: true });
    const freqs = [220, 247, 277, 294, 330, 349, 392, 440];
    const amps = [0.32, 0.31, 0.33, 0.30, 0.34, 0.31, 0.33, 0.30];

    // First voice creates the shared bus/limiter/outputCtx so the master tap can attach.
    const first = await callPageFn(page, async (freq, amp) => {
      const tone = await __qa.attachTone('qa-mt-0', 'mic', { freq, amp, peer: { name: 'QA多路0' } });
      return tone;
    }, freqs[0], amps[0]);
    await ctx.waitForPage(page, () => {
      const d = audioDiagnostics();
      return d.activeRoutes === 1 && d.output.state === 'running' && d.routes[0]?.anchorPaused === false && d.routes[0]?.currentTime > 0.1;
    }, { timeoutMs: 10000, label: 'first multi-talker voice playing' });
    const tap = await callPageFn(page, () => __qa.tapMaster());
    r.ok('QA Analyser 成功接入 master bus 输入与 audioLimiter 输出（零增益支路，不改应用路由）', tap.ok === true, JSON.stringify(tap));

    // Add the remaining 7 high-level voices; set every member to 200% via app setter.
    const setup = await callPageFn(page, async (freqsList, ampsList) => {
      const voices = [{ peerId: 'qa-mt-0', freq: freqsList[0], amp: ampsList[0] }];
      const p0 = peers.get('qa-mt-0');
      p0.level = 2; setAudioGain(p0.audios.mic, 2);
      for (let i = 1; i < freqsList.length; i++) {
        const info = { id: `qa-mt-${i}`, avatar: i % 6, name: `QA多路${i}`, ch: 0, mic: true, screen: false, sound: false, ptt: false, deaf: false };
        receive({ t: 'peer', info });
        const tone = await __qa.makeTone({ freq: freqsList[i], amp: ampsList[i], tag: `qa-mt-${i}` });
        const p = peers.get(info.id);
        attach(p, 'mic', __qa.trackOf(tone.id));
        p.level = 2; setAudioGain(p.audios.mic, 2);
        voices.push({ peerId: info.id, freq: freqsList[i], amp: ampsList[i] });
      }
      return {
        voices,
        members: [...peers.values()].filter(p => p.id.startsWith('qa-mt-')).map(p => ({ peerId: p.id, level: p.level, trackId: p.tracks.mic?.id, routeLevel: p.audioRoutes?.mic?.level ?? null })),
      };
    }, freqs, amps);

    // Window 1 immediately: includes the onset of the 7 new voices.
    const onset = await callPageFn(page, () => __qa.measureMaster(1300));
    await ctx.waitForPage(page, () => {
      const d = audioDiagnostics();
      return d.activeRoutes === 8 && d.routes.every(x => x.anchorPaused === false && x.currentTime > 0.2 && Math.abs(x.gainNodeValue - 2) < 0.12);
    }, { timeoutMs: 12000, label: '8 high-level voices playing at 200%' });
    await delay(250);
    // Window 2: steady state.
    const steady = await callPageFn(page, () => __qa.measureMaster(1300));
    // Window 3: another later window (limiter release / beating).
    await delay(200);
    const later = await callPageFn(page, () => __qa.measureMaster(800));
    const diag = await callPageFn(page, () => {
      const d = audioDiagnostics();
      const dbg = window.soundIsleAudioDebug || {};
      const guard = dbg.outputGuard || null;
      return {
        activeRoutes: d.activeRoutes, gains: d.gains, streamSources: d.streamSources, summary: d.summary.reason,
        output: {
          state: d.output.state, limiter: d.output.bus?.limiter, busGain: d.output.bus?.busGain,
          outputKeys: Object.keys(d.output), guardDiag: d.output.guard ?? d.output.outputGuard ?? d.output.safety ?? null,
        },
        debugKeys: Object.keys(dbg),
        outputGuard: guard ? { present: true, type: guard.constructor?.name || typeof guard } : { present: false },
        routes: d.routes.map(x => ({ peerId: x.peerId, level: x.level, targetGain: x.targetGain, gainNodeValue: x.gainNodeValue, anchorPaused: x.anchorPaused, anchorMuted: x.anchorMuted, reason: x.reason })),
      };
    });
    r.evidence('tap', tap);
    r.evidence('setup', setup);
    r.evidence('diag', diag);
    r.evidence('windows', { onset, steady, later });

    const theoreticalPeak = amps.reduce((sum, a) => sum + a * 2, 0); // coherent worst case
    const theoreticalRms = Math.sqrt(amps.reduce((sum, a) => sum + (a * 2) ** 2 / 2, 0)); // uncorrelated sum
    const windows = [onset, steady, later];
    const prePeak = Math.max(...windows.map(w => w.prePeak));
    const preRms = Math.max(...windows.map(w => w.preRms));
    const limiterPeak = Math.max(...windows.map(w => w.limiterPeak ?? w.postPeak));
    const limiterRms = Math.max(...windows.map(w => w.limiterRms ?? w.postRms));
    // "final" = the real last app node feeding outputCtx.destination (outputGuard when present)
    const finalPeak = Math.max(...windows.map(w => w.finalPeak ?? w.postPeak));
    const finalRms = Math.max(...windows.map(w => w.finalRms ?? w.postRms));
    const minReductionDb = Math.min(...windows.map(w => w.limiterReductionDbMin));
    const limiterPeakRatio = limiterPeak / prePeak;
    const limiterRmsRatio = limiterRms / preRms;
    const finalPeakRatio = finalPeak / prePeak;
    const finalRmsRatio = finalRms / preRms;
    const guardActive = tap.finalIsLimiter === false;
    r.evidence('summary', {
      voices: setup.voices.length, amps, freqs, routeGain: 2,
      theoreticalCoherentPeak: +theoreticalPeak.toFixed(3), theoreticalUncorrelatedRms: +theoreticalRms.toFixed(3),
      prePeak: +prePeak.toFixed(4), preRms: +preRms.toFixed(4),
      limiterPeak: +limiterPeak.toFixed(4), limiterRms: +limiterRms.toFixed(4),
      finalPeak: +finalPeak.toFixed(4), finalRms: +finalRms.toFixed(4),
      limiterPeakRatio: +limiterPeakRatio.toFixed(3), limiterRmsRatio: +limiterRmsRatio.toFixed(3),
      finalPeakRatio: +finalPeakRatio.toFixed(3), finalRmsRatio: +finalRmsRatio.toFixed(3),
      guardActive, finalSource: tap.finalSource, finalIsLimiter: tap.finalIsLimiter,
      outputGuardPresent: tap.outputGuardPresent, finalNodeIsGuard: tap.finalNodeIsGuard,
      limiterReductionDbMin: minReductionDb, limiter: diag.output.limiter, outputGuardDiag: diag.outputGuard,
      windows: windows.map(w => ({
        ms: w.ms,
        prePeak: +w.prePeak.toFixed(4), preRms: +w.preRms.toFixed(4),
        limiterPeak: +(w.limiterPeak ?? w.postPeak).toFixed(4), limiterRms: +(w.limiterRms ?? w.postRms).toFixed(4),
        finalPeak: +(w.finalPeak ?? w.postPeak).toFixed(4), finalRms: +(w.finalRms ?? w.postRms).toFixed(4),
        reductionDb: w.limiterReductionDbMin,
      })),
    });

    r.ok('8 条远端路由同时活跃、8 个路由 Gain、8 个 StreamSource、无 MediaElementSource、全部 ok',
      diag.activeRoutes === 8 && diag.gains === 8 && diag.streamSources === 8 && diag.summary === 'ok' && diag.routes.every(x => x.reason === 'ok' && x.level === 2 && x.targetGain === 2 && Math.abs(x.gainNodeValue - 2) < 0.12 && x.anchorPaused === false && x.anchorMuted === true),
      JSON.stringify({ active: diag.activeRoutes, gains: diag.gains, sources: diag.streamSources, summary: diag.summary, sample: diag.routes.slice(0, 2) }));
    r.ok('8 名成员均设置 200% 成员音量（route level=2、targetGain=2、GainNode≈2）', setup.members.length === 8 && setup.members.every(m => m.level === 2 && m.routeLevel === 2), JSON.stringify(setup.members.slice(0, 3)));
    r.ok('无母带保护的理论叠加峰值 > 1.2（8 路 amp 0.30–0.34 × Gain 2，无保护会超过满刻度）',
      theoreticalPeak > 1.2, `理论相干峰值≈${theoreticalPeak.toFixed(2)}，实测 limiter 前峰值=${prePeak.toFixed(4)}`);
    r.ok('limiter 前（bus 输出）确实是高电平混音：实测峰值 > 1.0 且 RMS > 0.5',
      prePeak > 1.0 && preRms > 0.5, `prePeak=${prePeak.toFixed(4)}（理论≈${theoreticalPeak.toFixed(2)}），preRms=${preRms.toFixed(4)}（理论不相关≈${theoreticalRms.toFixed(2)}）`);
    r.ok('最终安全级已接入 destination：最终输出节点不是 limiter 而是后级 guard（WaveShaper）',
      guardActive && (tap.finalNodeIsGuard === true || /WaveShaper/.test(tap.finalSource || '')),
      JSON.stringify({ finalSource: tap.finalSource, finalIsLimiter: tap.finalIsLimiter, outputGuardPresent: tap.outputGuardPresent, finalNodeIsGuard: tap.finalNodeIsGuard, debugKeys: diag.debugKeys }));
    r.below('【硬断言】最终 guard 输出峰值 < 1.0（无硬削波/爆音）', finalPeak, 1.0, `finalPeak=${finalPeak.toFixed(4)}；三个采样窗口=[${windows.map(w => (w.finalPeak ?? w.postPeak).toFixed(3)).join(', ')}]；limiter 后峰值=[${windows.map(w => (w.limiterPeak ?? w.postPeak).toFixed(3)).join(', ')}]`);
    r.below('【硬断言・更严】最终 guard 输出峰值 < 0.99（验证 ≤0.98 渐近上限生效）', finalPeak, 0.99, `finalPeak=${finalPeak.toFixed(5)}`);
    r.above('最终输出确实可听且未被压成静音：RMS > 0.02', finalRms, 0.02, `finalRms=${finalRms.toFixed(4)}`);
    r.above('最终输出 RMS 仍保有可用响度（> 0.1）', finalRms, 0.1, `finalRms=${finalRms.toFixed(4)}`);
    r.ok('guard 确实压低了 limiter 过冲：limiter 输出峰值 > 0.99（原过冲仍在证据中）且最终峰值 < limiter 输出峰值',
      limiterPeak > 0.99 && finalPeak < limiterPeak,
      `limiterPeak=${limiterPeak.toFixed(4)} → finalPeak=${finalPeak.toFixed(4)}（guard 降低 ${(limiterPeak - finalPeak).toFixed(4)}）`);
    r.ok('主 limiter 确实介入：limiter 输出峰值相对输入下降 ≥ 25%，limiter 输出 RMS 相对输入下降 ≥ 25%',
      limiterPeakRatio < 0.75 && limiterRmsRatio < 0.75,
      `limiterPeakRatio=${limiterPeakRatio.toFixed(3)}（${prePeak.toFixed(3)}→${limiterPeak.toFixed(3)}），limiterRmsRatio=${limiterRmsRatio.toFixed(3)}（${preRms.toFixed(3)}→${limiterRms.toFixed(3)}）`);
    r.ok('母带保护整体显著：最终峰值 < 无保护理论相干峰值的 50%，最终 RMS < 无保护理论 RMS 的 75%',
      finalPeak < 0.5 * theoreticalPeak && finalRms < 0.75 * theoreticalRms,
      `finalPeak/theoreticalPeak=${(finalPeak / theoreticalPeak).toFixed(3)}（${theoreticalPeak.toFixed(2)}→${finalPeak.toFixed(3)}），finalRms/theoreticalRms=${(finalRms / theoreticalRms).toFixed(3)}（${theoreticalRms.toFixed(3)}→${finalRms.toFixed(3)}）`);
    r.ok('limiter 实际增益衰减为负（DynamicsCompressor.reduction 最小值 < -1 dB）', typeof minReductionDb === 'number' && minReductionDb < -1, `minReduction=${minReductionDb} dB`);
    r.ok('master limiter 为真实 DynamicsCompressorNode（参数随应用当前配置记录在 evidence；不固定旧调参）',
      !!diag.output.limiter && typeof diag.output.limiter.threshold === 'number' && typeof diag.output.limiter.ratio === 'number' && typeof diag.output.limiter.attack === 'number',
      JSON.stringify({ limiter: diag.output.limiter, postSource: tap.finalSource, finalIsLimiter: tap.finalIsLimiter, guardDiag: diag.outputGuard }));

    r.note('测量点：QA AnalyserNode 分别接 audioBus 输出（limiter 输入，pre）、audioLimiter 输出（limiter 后）与最终进入 outputCtx.destination 的 master 输出节点（post/final；修复后为 outputGuard WaveShaper），各自经 0 增益节点到 destination（静音支路、不改应用路由）；同一时刻采样 2048 点窗口，重复 16ms，窗口 0.8–1.3s。');
    r.note('历史对照：加入 outputGuard 之前，同场景 limiter 输出峰值 1.1626（稳态也过冲）→ 最终断言改为测 guard 最终输出，并保留 limiter 后过冲值作为证据；未放宽 <1.0 断言。');
    r.note('均为合成音轨（不同频率正弦，幅度 0.30–0.34，成员音量 200%）；不代表真人语音/真实 SFU 混音，但经过真实应用路由、bus 与 DynamicsCompressor。');
  },
};
