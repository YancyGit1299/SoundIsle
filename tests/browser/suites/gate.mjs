// Real AudioWorklet verification of site/gate.js using OfflineAudioContext.
// Synthetic signals are rendered through the actual worklet; output audio is analysed.
export default {
  id: 'gate',
  title: '真实 AudioWorklet 说话门限：正常/轻声、低噪不误开、词尾释放、-65 直通、400% 限幅（OfflineAudioContext）',
  tags: [
    '真实 Chrome 中执行（AudioWorklet / OfflineAudioContext / 真实 site/gate.js）',
    '合成信号（正弦语音、确定性白噪、渐变噪声、探针尾音）',
    '无故障注入',
  ],
  async run(ctx) {
    const { recorder: r, callPageFn } = ctx;
    const page = await ctx.openPlainPage();
    const data = await callPageFn(page, async () => {
      const SR = 48000;
      const sleep = ms => new Promise(res => setTimeout(res, ms));
      function mulberry32(seed) {
        let a = seed >>> 0;
        return () => {
          a |= 0; a = (a + 0x6D2B79F5) | 0;
          let t = Math.imul(a ^ (a >>> 15), 1 | a);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }
      const sineAmp = db => Math.SQRT2 * Math.pow(10, db / 20);
      const noiseAmp = db => Math.sqrt(3) * Math.pow(10, db / 20);
      const addNoise = (out, start, end, db, seed) => {
        const rng = mulberry32(seed), amp = noiseAmp(db);
        const s = Math.max(0, Math.round(start * SR)), e = Math.min(out.length, Math.round(end * SR));
        for (let i = s; i < e; i++) out[i] += (rng() * 2 - 1) * amp;
      };
      const addSine = (out, start, end, freq, db) => {
        const amp = sineAmp(db);
        const s = Math.max(0, Math.round(start * SR)), e = Math.min(out.length, Math.round(end * SR));
        for (let i = s; i < e; i++) out[i] += amp * Math.sin(2 * Math.PI * freq * i / SR);
      };
      const addRampThenHold = (out, rampEnd, end, db0, db1, dbHold, seed) => {
        const rng = mulberry32(seed), e = Math.min(out.length, Math.round(end * SR));
        for (let i = 0; i < e; i++) {
          const t = i / SR;
          const db = t < rampEnd ? db0 + (db1 - db0) * (t / rampEnd) : dbHold;
          out[i] += (rng() * 2 - 1) * noiseAmp(db);
        }
      };
      const rmsOf = (data, start, end) => {
        let sum = 0, n = 0;
        const s = Math.max(0, Math.round(start * SR)), e = Math.min(data.length, Math.round(end * SR));
        for (let i = s; i < e; i++) { sum += data[i] * data[i]; n++; }
        return n ? Math.sqrt(sum / n) : 0;
      };
      const peakOf = (data, start, end) => {
        let p = 0;
        const s = Math.max(0, Math.round(start * SR)), e = Math.min(data.length, Math.round(end * SR));
        for (let i = s; i < e; i++) { const a = Math.abs(data[i]); if (a > p) p = a; }
        return p;
      };
      async function render(build, { volume = 100, threshold = -48, duration = 1.6 } = {}) {
        const ctx = new OfflineAudioContext(1, Math.round(SR * duration), SR);
        await ctx.audioWorklet.addModule('/gate.js');
        const node = new AudioWorkletNode(ctx, 'speech-gate', {
          numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit',
        });
        const input = new Float32Array(Math.round(SR * duration));
        build(input);
        const buffer = ctx.createBuffer(1, input.length, SR);
        buffer.copyToChannel(input, 0);
        const src = ctx.createBufferSource(); src.buffer = buffer;
        src.connect(node); node.connect(ctx.destination);
        const messages = [];
        node.port.onmessage = ev => { const d = ev.data || {}; messages.push({ db: d.db, open: d.open }); };
        node.port.postMessage({ volume, threshold });
        await sleep(15);
        src.start(0);
        const rendered = await ctx.startRendering();
        await sleep(60);
        return { output: rendered.getChannelData(0), input, messages };
      }
      function envelope(gOut, rOut, fromT, toT, winMs = 4, hopMs = 1) {
        const win = Math.max(8, Math.round(SR * winMs / 1000)), hop = Math.max(1, Math.round(SR * hopMs / 1000));
        const res = [];
        for (let pos = Math.round(fromT * SR); pos + win <= Math.round(toT * SR); pos += hop) {
          let gs = 0, rs = 0;
          for (let i = pos; i < pos + win; i++) { gs += gOut[i] * gOut[i]; rs += rOut[i] * rOut[i]; }
          const g = Math.sqrt(gs / win), rr = Math.sqrt(rs / win);
          res.push({ t: (pos + win / 2) / SR, gain: rr > 1e-9 ? g / rr : 0 });
        }
        return res;
      }
      const avgGain = (env, fromT, toT) => {
        const xs = env.filter(e => e.t >= fromT && e.t <= toT);
        return xs.length ? xs.reduce((a, e) => a + e.gain, 0) / xs.length : null;
      };
      const firstBelow = (env, fromT, thr) => { for (const e of env) if (e.t >= fromT && e.gain < thr) return e.t; return null; };
      const ms = (t, fromT) => (t == null ? null : Math.round((t - fromT) * 1000 * 10) / 10);
      const round = (v, d = 5) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(d)) : v);
      const out = {
        userAgent: navigator.userAgent,
        offline: true,
        sampleRate: SR,
        audioWorkletNode: typeof AudioWorkletNode,
        offlineAudioContext: typeof OfflineAudioContext,
        cases: {},
      };

      // 1) Normal speech: noise floor -65 lead-in, speech -24 dBFS, then -56 dBFS probe tail.
      {
        const build = input => { addNoise(input, 0, 0.25, -65, 11); addSine(input, 0.25, 0.85, 220, -24); addSine(input, 0.85, 1.30, 440, -56); };
        const g = await render(build, { volume: 100, threshold: -48, duration: 1.6 });
        const ref = await render(build, { volume: 100, threshold: -65, duration: 1.6 });
        const speechEnd = 0.85;
        const env = envelope(g.output, ref.output, 0.20, 1.36, 4, 1);
        const body = envelope(g.output, ref.output, 0.35, 0.80, 10, 2);
        const onset = envelope(g.output, ref.output, 0.20, 0.40, 4, 1).find(e => e.gain >= 0.5);
        out.cases.normal = {
          threshold: -48, volume: 100,
          preSpeechOutRms: round(rmsOf(g.output, 0.06, 0.20)),
          speechInRms: round(rmsOf(g.input, 0.40, 0.80)),
          speechOutRms: round(rmsOf(g.output, 0.40, 0.80)),
          bodyGainAvg: round(avgGain(body, 0.35, 0.80)),
          holdGainAvg: round(avgGain(env, speechEnd + 0.02, speechEnd + 0.075)),
          t95Ms: ms(firstBelow(env, speechEnd, 0.95), speechEnd),
          t50Ms: ms(firstBelow(env, speechEnd, 0.5), speechEnd),
          t10Ms: ms(firstBelow(env, speechEnd, 0.1), speechEnd),
          t1Ms: ms(firstBelow(env, speechEnd, 0.01), speechEnd),
          afterReleaseGainAvg: round(avgGain(env, 1.30, 1.34)),
          afterReleaseOutRms: round(rmsOf(g.output, 1.30, 1.34)),
          openLatencyMs: onset ? ms(onset.t, 0.25) : null,
          messages: {
            count: g.messages.length,
            openTrue: g.messages.some(m => m.open === true),
            openFalse: g.messages.some(m => m.open === false),
            allNumeric: g.messages.every(m => typeof m.db === 'number' && m.db >= -90 && m.db <= 0 && typeof m.open === 'boolean'),
            sample: g.messages.slice(0, 3),
            last: g.messages.slice(-3),
          },
        };
      }
      // 2) Quiet speech (-42 dBFS) vs low ambient (-65), threshold -48; also at 400% volume.
      {
        const build = input => { addNoise(input, 0, 0.15, -65, 21); addSine(input, 0.20, 0.70, 300, -42); addNoise(input, 0.70, 1.20, -65, 22); };
        const g = await render(build, { volume: 100, threshold: -48, duration: 1.2 });
        const ref = await render(build, { volume: 100, threshold: -65, duration: 1.2 });
        const env = envelope(g.output, ref.output, 0.20, 0.75, 10, 2);
        const body = env.filter(e => e.t >= 0.32 && e.t <= 0.68);
        const onset = env.find(e => e.gain >= 0.5);
        const g4 = await render(build, { volume: 400, threshold: -48, duration: 1.2 });
        const r4 = await render(build, { volume: 400, threshold: -65, duration: 1.2 });
        const env4 = envelope(g4.output, r4.output, 0.20, 0.75, 10, 2);
        const body4 = env4.filter(e => e.t >= 0.32 && e.t <= 0.68);
        out.cases.quiet = {
          threshold: -48, volume: 100,
          inRmsBody: round(rmsOf(g.input, 0.35, 0.65)),
          outRmsBody: round(rmsOf(g.output, 0.35, 0.65)),
          bodyGainAvg: round(body.length ? body.reduce((a, e) => a + e.gain, 0) / body.length : null),
          bodyGainMin: round(body.length ? Math.min(...body.map(e => e.gain)) : null),
          openLatencyMs: onset ? ms(onset.t, 0.20) : null,
          at400: {
            outRmsBody: round(rmsOf(g4.output, 0.35, 0.65)),
            ratioToInput: round(rmsOf(g4.output, 0.35, 0.65) / rmsOf(g4.input, 0.35, 0.65)),
            bodyGainAvg: round(body4.length ? body4.reduce((a, e) => a + e.gain, 0) / body4.length : null),
            bodyGainMin: round(body4.length ? Math.min(...body4.map(e => e.gain)) : null),
          },
          messages: { count: g.messages.length, openTrue: g.messages.some(m => m.open === true) },
        };
      }
      // 3) Low noise -60 dBFS, threshold -48 and -65, volume 100/400: must not open.
      {
        const build = input => addNoise(input, 0, 1.4, -60, 31);
        const g = await render(build, { volume: 100, threshold: -48, duration: 1.4 });
        const g4 = await render(build, { volume: 400, threshold: -48, duration: 1.4 });
        const ref = await render(build, { volume: 100, threshold: -65, duration: 1.4 });
        out.cases.lowNoise = {
          threshold: -48,
          inRms: round(rmsOf(g.input, 0.15, 1.35)),
          refRms: round(rmsOf(ref.output, 0.15, 1.35)),
          outRms100: round(rmsOf(g.output, 0.15, 1.35)),
          outPeak100: round(peakOf(g.output, 0.15, 1.35)),
          outRms400: round(rmsOf(g4.output, 0.15, 1.35)),
          outPeak400: round(peakOf(g4.output, 0.15, 1.35)),
          openTrue: g.messages.some(m => m.open === true),
          messages: { count: g.messages.length, openTrue: g.messages.some(m => m.open === true), sample: g.messages.slice(0, 2) },
        };
      }
      // 4) High noise -40 dBFS present from t=0: noise floor learns it; must not open.
      {
        const build = input => addNoise(input, 0, 1.6, -40, 41);
        const g = await render(build, { volume: 100, threshold: -48, duration: 1.6 });
        const g4 = await render(build, { volume: 400, threshold: -48, duration: 1.6 });
        const ref = await render(build, { volume: 100, threshold: -65, duration: 1.6 });
        out.cases.highNoise = {
          threshold: -48,
          inRms: round(rmsOf(g.input, 0.2, 1.5)),
          refRms: round(rmsOf(ref.output, 0.2, 1.5)),
          outRms100: round(rmsOf(g.output, 0.2, 1.5)),
          outPeak100: round(peakOf(g.output, 0.2, 1.5)),
          outRms400: round(rmsOf(g4.output, 0.2, 1.5)),
          openTrue: g.messages.some(m => m.open === true),
          messages: { count: g.messages.length, openTrue: g.messages.some(m => m.open === true), last: g.messages.slice(-2) },
        };
      }
      // 5) Gradual ambient rise -60 -> -40 dBFS over 500 ms, then hold: must not open.
      {
        const build = input => addRampThenHold(input, 0.5, 1.5, -60, -40, -40, 51);
        const g = await render(build, { volume: 100, threshold: -48, duration: 1.5 });
        const ref = await render(build, { volume: 100, threshold: -65, duration: 1.5 });
        out.cases.rampNoise = {
          threshold: -48,
          inRmsLate: round(rmsOf(g.input, 0.9, 1.4)),
          refRmsLate: round(rmsOf(ref.output, 0.9, 1.4)),
          outRms: round(rmsOf(g.output, 0.05, 1.45)),
          outPeak: round(peakOf(g.output, 0.05, 1.45)),
          openTrue: g.messages.some(m => m.open === true),
          messages: { count: g.messages.length, openTrue: g.messages.some(m => m.open === true) },
        };
      }
      // 6) -65 passthrough (including low noise and onset), plus low noise muted at -48.
      {
        const buildPass = input => { addSine(input, 0.10, 0.40, 440, -30); addSine(input, 0.40, 0.70, 440, -20); };
        const g = await render(buildPass, { volume: 100, threshold: -65, duration: 0.9 });
        const onsetOf = (data, thr, fromT) => {
          for (let i = Math.round(fromT * SR); i < data.length; i++) if (Math.abs(data[i]) > thr) return i / SR;
          return null;
        };
        const inOn = onsetOf(g.input, 0.01, 0.09), outOn = onsetOf(g.output, 0.003, 0.09);
        const buildNoise = input => addNoise(input, 0, 0.6, -60, 61);
        const passNoise = await render(buildNoise, { volume: 100, threshold: -65, duration: 0.6 });
        const gatedNoise = await render(buildNoise, { volume: 100, threshold: -48, duration: 0.6 });
        out.cases.passthrough = {
          threshold: -65, volume: 100,
          seg1Ratio: round(rmsOf(g.output, 0.15, 0.35) / rmsOf(g.input, 0.15, 0.35)),
          seg1OutRms: round(rmsOf(g.output, 0.15, 0.35)),
          seg2Ratio: round(rmsOf(g.output, 0.45, 0.65) / rmsOf(g.input, 0.45, 0.65)),
          onsetLatencyMs: inOn != null && outOn != null ? Math.round((outOn - inOn) * 1000 * 100) / 100 : null,
          noisePassRatio: round(rmsOf(passNoise.output, 0.1, 0.5) / rmsOf(passNoise.input, 0.1, 0.5)),
          lowNoiseAt65OutRms: round(rmsOf(passNoise.output, 0.1, 0.5)),
          lowNoiseAt48OutRms: round(rmsOf(gatedNoise.output, 0.1, 0.5)),
          messages: { count: g.messages.length, allOpen: g.messages.length ? g.messages.every(m => m.open === true) : null },
        };
      }
      // 7) 400%: hot full-scale input limited; low-level input gets ~4x linear gain.
      {
        const buildHot = input => addSine(input, 0.05, 0.85, 220, -3);
        const hot = await render(buildHot, { volume: 400, threshold: -65, duration: 1.0 });
        const hotGated = await render(buildHot, { volume: 400, threshold: -48, duration: 1.0 });
        const buildLow = input => addSine(input, 0.10, 0.50, 440, -40);
        const low4 = await render(buildLow, { volume: 400, threshold: -65, duration: 0.7 });
        const low1 = await render(buildLow, { volume: 100, threshold: -65, duration: 0.7 });
        const countAbove = (data, thr) => { let c = 0; for (const v of data) if (Math.abs(v) >= thr) c++; return c; };
        const longestRun = (data, thr) => { let run = 0, best = 0; for (const v of data) { if (Math.abs(v) >= thr) { run++; if (run > best) best = run; } else run = 0; } return best; };
        out.cases.hot400 = {
          inputPeak: round(peakOf(hot.input, 0.05, 0.85)),
          inputRms: round(rmsOf(hot.input, 0.05, 0.85)),
          atThresholdMinus65: {
            peak: round(peakOf(hot.output, 0.05, 0.85)),
            rms: round(rmsOf(hot.output, 0.05, 0.85)),
            samplesOver094: countAbove(hot.output, 0.94),
            longestRunOver092: longestRun(hot.output, 0.92),
          },
          atThresholdMinus48: {
            peak: round(peakOf(hotGated.output, 0.05, 0.85)),
            rms: round(rmsOf(hotGated.output, 0.05, 0.85)),
            samplesOver094: countAbove(hotGated.output, 0.94),
          },
          quietSignal400: {
            outRms: round(rmsOf(low4.output, 0.15, 0.45)),
            ref100Rms: round(rmsOf(low1.output, 0.15, 0.45)),
            ratioToRef100: round(rmsOf(low4.output, 0.15, 0.45) / rmsOf(low1.output, 0.15, 0.45)),
            outPeak: round(peakOf(low4.output, 0.15, 0.45)),
          },
          messages: { count: hot.messages.length },
        };
      }
      // 8) Hysteresis: open at -24; -50 stays open (>= close -54); -58 releases after hold.
      {
        const build = input => { addNoise(input, 0, 0.15, -65, 71); addSine(input, 0.20, 0.55, 220, -24); addSine(input, 0.55, 0.75, 220, -50); addSine(input, 0.75, 1.15, 220, -58); };
        const g = await render(build, { volume: 100, threshold: -48, duration: 1.5 });
        const ref = await render(build, { volume: 100, threshold: -65, duration: 1.5 });
        const env = envelope(g.output, ref.output, 0.20, 1.35, 10, 2);
        out.cases.hysteresis = {
          atBodyGainAvg: round(avgGain(env, 0.30, 0.52)),
          stayOpenAtMinus50GainAvg: round(avgGain(env, 0.60, 0.72)),
          closedAfterMinus58GainAvg: round(avgGain(env, 0.98, 1.12)),
        };
      }
      return out;
    });

    const c = data.cases;
    r.evidence('engine', { offline: true, sampleRate: data.sampleRate, audioWorkletNode: data.audioWorkletNode, offlineAudioContext: data.offlineAudioContext, module: '/gate.js', userAgent: data.userAgent });
    r.evidence('cases', c);
    r.note('真实 AudioWorklet：在 OfflineAudioContext 中 addModule("/gate.js") 并创建 speech-gate 节点，输出音频由页面内分析（非 Node vm 模拟）。');
    r.note('信号为页面内合成的确定性正弦/白噪；语音结束后的“探针尾音”(-56 dBFS) 用于观测门增益包络（gated/ref，参考运行 threshold=-65）。');

    r.ok('OfflineAudioContext + AudioWorkletNode 可用，site/gate.js 成功加载（无异常）', data.audioWorkletNode === 'function' && data.offlineAudioContext === 'function');

    const normal = c.normal;
    r.below('正常语音前（-65 底噪）门关闭：输出 RMS≈0', normal.preSpeechOutRms, 0.0002);
    r.between('正常语音主体门增益≈1（-24 dBFS 语音不被压）', normal.bodyGainAvg, 0.93, 1.07, `in=${normal.speechInRms}, out=${normal.speechOutRms}`);
    r.atLeast('词尾保持（80 ms 窗口内）门增益≥0.9', normal.holdGainAvg, 0.9, `holdAvg=${normal.holdGainAvg}`);
    r.between('词尾释放 50% 时间 80–120 ms', normal.t50Ms, 80, 120, `t50=${normal.t50Ms}ms`);
    r.between('词尾释放 10% 时间 80–122 ms', normal.t10Ms, 80, 122, `t10=${normal.t10Ms}ms`);
    r.between('词尾 1% 残余释放时间 80–140 ms（最终实现 hold 80ms + release τ4ms；1% 尾略长于 10%）', normal.t1Ms, 80, 140, `t95=${normal.t95Ms}, t50=${normal.t50Ms}, t10=${normal.t10Ms}, t1=${normal.t1Ms}`);
    r.between('词尾全增益保持结束点 t95 在 80–120 ms', normal.t95Ms, 80, 120, `t95=${normal.t95Ms}ms`);
    r.below('词尾释放后输出回到静音（增益≈0）', normal.afterReleaseGainAvg, 0.01, `afterReleaseOutRms=${normal.afterReleaseOutRms}`);
    r.between('语音开启延迟约 20–26ms（实测 5–60ms 内）', normal.openLatencyMs, 5, 60, `openLatency=${normal.openLatencyMs}ms`);

    const quiet = c.quiet;
    r.between('轻声（-42 dBFS，阈值 -48）主体门增益≈1', quiet.bodyGainAvg, 0.88, 1.12, `outRms=${quiet.outRmsBody}, inRms=${quiet.inRmsBody}`);
    r.above('轻声主体门增益最小值 > 0.75（无中途断续）', quiet.bodyGainMin, 0.75, `min=${quiet.bodyGainMin}`);
    r.above('轻声确实有输出（RMS > 0.005）', quiet.outRmsBody, 0.005);
    r.between('轻声开启延迟 5–60ms', quiet.openLatencyMs, 5, 60, `openLatency=${quiet.openLatencyMs}ms`);
    r.between('400% 音量下轻声仍开门（检测在增益前）：门增益≈1', quiet.at400.bodyGainAvg, 0.88, 1.12, `gainAvg=${quiet.at400.bodyGainAvg}, min=${quiet.at400.bodyGainMin}`);
    r.between('400% 轻声输出约 4× 输入（未压缩区）', quiet.at400.ratioToInput, 3.5, 4.5, `ratio=${quiet.at400.ratioToInput}`);

    const low = c.lowNoise;
    r.above('低噪测试样本确实有信号（参考直通 RMS > 5e-4）', low.refRms, 0.0005, `in=${low.inRms}`);
    r.below('-60 dBFS 低噪（阈值 -48）不误开：输出 RMS < 1e-4', low.outRms100, 0.0001, `outRms=${low.outRms100}, peak=${low.outPeak100}`);
    r.below('低噪 100% 时输出峰值 < 5e-4', low.outPeak100, 0.0005);
    r.below('低噪 400% 时仍不误开：输出 RMS < 3e-4', low.outRms400, 0.0003);
    r.equal('低噪不误开时心跳消息不含 open=true', low.openTrue, false);

    const high = c.highNoise;
    r.above('高噪样本确实有信号（参考直通 RMS > 0.005）', high.refRms, 0.005, `in=${high.inRms}`);
    r.below('-40 dBFS 高噪从 t=0 起（阈值 -48）不误开：输出 RMS < 1e-4', high.outRms100, 0.0001, `outRms=${high.outRms100}, peak=${high.outPeak100}`);
    r.below('高噪 100% 时输出峰值 < 5e-4', high.outPeak100, 0.0005);
    r.below('高噪 400% 时仍不误开：输出 RMS < 3e-4', high.outRms400, 0.0003);
    r.equal('高噪不误开时心跳消息不含 open=true', high.openTrue, false);

    const ramp = c.rampNoise;
    r.above('渐变噪声尾段确实有信号（参考直通 RMS > 0.005）', ramp.refRmsLate, 0.005, `in=${ramp.inRmsLate}`);
    r.below('-60→-40 dBFS 渐变 500ms 不误开：输出 RMS < 2e-4', ramp.outRms, 0.0002, `outRms=${ramp.outRms}, peak=${ramp.outPeak}`);
    r.equal('渐变噪声测试不含 open=true', ramp.openTrue, false);

    const pass = c.passthrough;
    r.between('-65 直通：-30 dBFS 段输出/输入比≈1', pass.seg1Ratio, 0.95, 1.05, `ratio=${pass.seg1Ratio}`);
    r.between('-65 直通：-20 dBFS 段输出/输入比受软压缩略降', pass.seg2Ratio, 0.85, 1.02, `ratio=${pass.seg2Ratio}`);
    r.below('-65 直通：输入开始后输出几乎立即出现（<5ms）', pass.onsetLatencyMs, 5, `onsetLatency=${pass.onsetLatencyMs}ms`);
    r.between('-65 直通：-60 dBFS 低噪输出/输入比≈1', pass.noisePassRatio, 0.85, 1.15, `ratio=${pass.noisePassRatio}`);
    r.above('-65 直通：低噪输出 RMS > 5e-4（确实通过）', pass.lowNoiseAt65OutRms, 0.0005);
    r.below('-48（有门限）：同样低噪输出 RMS < 1e-4（确实被门挡）', pass.lowNoiseAt48OutRms, 0.0001);
    if (pass.messages.count > 0) r.equal('-65 时心跳消息 open 始终为 true', pass.messages.allOpen, true);

    const hot = c.hot400;
    r.between('400% 热信号输入峰值≈1（0 dBFS）', hot.inputPeak, 0.95, 1.05, `inputPeak=${hot.inputPeak}`);
    r.below('400% + 热信号（-65）：输出峰值 < 0.95', hot.atThresholdMinus65.peak, 0.95, `peak=${hot.atThresholdMinus65.peak}`);
    r.below('400% 限幅渐近上限 ≤ 0.91（最终实现 ceiling 0.90；首版 0.93 已调整）', hot.atThresholdMinus65.peak, 0.91);
    r.equal('400% 热信号无 ≥0.94 的硬削波样本', hot.atThresholdMinus65.samplesOver094, 0);
    r.above('400% 热信号峰值 > 0.85（限幅确实生效而非静音/过度衰减）', hot.atThresholdMinus65.peak, 0.85);
    r.between('400% 热信号输出 RMS 在 0.2–0.75（压缩+限幅后）', hot.atThresholdMinus65.rms, 0.2, 0.75, `rms=${hot.atThresholdMinus65.rms}`);
    r.below('400% 热信号（-48 门限，门打开）峰值也 < 0.95', hot.atThresholdMinus48.peak, 0.95, `peak=${hot.atThresholdMinus48.peak}`);
    r.between('400% 低电平信号线性增益约 4×（未触限幅）', hot.quietSignal400.ratioToRef100, 3.6, 4.4, `ratio=${hot.quietSignal400.ratioToRef100}`);
    r.below('400% 低电平输出峰值 < 0.8（不触发软限幅）', hot.quietSignal400.outPeak, 0.8);

    const hyst = c.hysteresis;
    r.above('滞回：-24 语音主体门开（增益≈1）', hyst.atBodyGainAvg, 0.9);
    r.above('滞回：降到 -50（介于 close -54 与 open -48）仍保持开门', hyst.stayOpenAtMinus50GainAvg, 0.8, `gain=${hyst.stayOpenAtMinus50GainAvg}`);
    r.below('滞回：降到 -58 后保持+释放结束，门关闭', hyst.closedAfterMinus58GainAvg, 0.1, `gain=${hyst.closedAfterMinus58GainAvg}`);

    const msg = normal.messages;
    if (msg.count > 0) {
      r.ok('正常语音心跳消息 {db,open}：含 open=true 与 open=false，db 在 -90..0', msg.openTrue && msg.openFalse && msg.allNumeric, `count=${msg.count}`);
      if (high.messages.count > 0 && high.messages.last.length) {
        const last = high.messages.last[high.messages.last.length - 1];
        r.between('高噪心跳 db 反映环境约 -40 dBFS', last.db, -46, -35, `db=${last.db}, open=${last.open}`);
      }
    } else {
      r.note('OfflineAudioContext 渲染期间 worklet port 心跳未在页面内收到（离线渲染消息时序）；门行为已由输出音频分析验证，实时麦克风通路与 readout 由 defaults 组覆盖。');
    }
  },
};
