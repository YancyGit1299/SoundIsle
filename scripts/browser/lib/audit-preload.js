// Injected before any page script runs (via Page.addScriptToEvaluateOnNewDocument).
// It observes REAL WebAudio / media API calls in the page. Nothing here changes
// app behaviour unless a test explicitly enables a fault injector:
//   __audit.sinkBehavior  -> audio output device switch failure
//   __audit.playBehavior  -> HTMLMediaElement.play() rejection (autoplay block)
// All bookkeeping avoids strong references to app nodes/elements (WeakRef/WeakMap)
// so heap checks remain meaningful.
(() => {
  'use strict';
  if (window.__audit) return;

  const trackIdsOf = obj => {
    try {
      if (!obj) return [];
      if (typeof obj.getAudioTracks === 'function') return obj.getAudioTracks().map(t => t.id);
      if (typeof obj.getTracks === 'function') return obj.getTracks().filter(t => t.kind === 'audio').map(t => t.id);
    } catch {}
    return [];
  };

  const audit = {
    counts: {
      audioContexts: 0,
      mediaElementSources: 0,
      mediaStreamSources: 0,
      mediaStreamDestinations: 0,
      gains: 0,
      compressors: 0,
      analysers: 0,
      oscillators: 0,
      connect: 0,
      disconnect: 0,
    },
    qaMode: 0,
    ownNodes: new WeakSet(),
    ownContexts: new WeakSet(),
    contexts: [],
    sourceRecords: [],
    gainRecords: [],
    destinationRecords: [],
    sinkCalls: [],
    playCalls: [],
    ctxEvents: [],
    addModuleCalls: [],
    destinationSources: [],
    errors: [],
    edges: new WeakMap(),
    sourceNodeMeta: new WeakMap(),
    gainNodeMeta: new WeakMap(),
    sinkBehavior: null,
    playBehavior: null,
    startedAt: performance.now(),
  };
  window.__audit = audit;

  window.addEventListener('error', e => {
    audit.errors.push({ kind: 'error', message: String(e.message || e.error || ''), at: performance.now() });
  });
  window.addEventListener('unhandledrejection', e => {
    audit.errors.push({
      kind: 'unhandledrejection',
      message: String(e.reason?.name || '') + ': ' + String(e.reason?.message || e.reason || ''),
      at: performance.now(),
    });
  });

  // --- AudioContext wrapper (counts app contexts; QA context creation is marked own) ---
  const NativeAC = window.AudioContext;
  let contextSeq = 0;
  if (NativeAC) {
    function QAAudioContext(...args) {
      const own = audit.qaMode > 0;
      const ctx = new NativeAC(...args);
      audit.counts.audioContexts++;
      const meta = {
        id: ++contextSeq,
        weak: new WeakRef(ctx),
        own,
        latencyHint: args[0]?.latencyHint || 'interactive',
        sampleRate: args[0]?.sampleRate || null,
        createdAt: performance.now(),
      };
      audit.contexts.push(meta);
      if (own) audit.ownContexts.add(ctx);
      return ctx;
    }
    QAAudioContext.prototype = NativeAC.prototype;
    Object.setPrototypeOf(QAAudioContext, NativeAC);
    window.AudioContext = QAAudioContext;
  }

  const BaseProto = (window.BaseAudioContext || NativeAC)?.prototype;
  const AudioCtxProto = NativeAC?.prototype;
  // Some factories live on AudioContext.prototype (MediaStream/MediaElement sources,
  // MediaStreamDestination), others on BaseAudioContext.prototype (GainNode, ...).
  // Patch whichever prototype actually owns the method, once.
  const patchBase = (method, wrap) => {
    for (const proto of [BaseProto, AudioCtxProto]) {
      if (!proto || typeof proto[method] !== 'function') continue;
      const current = proto[method];
      if (current.__qaWrapped) continue;
      const wrapped = wrap(current);
      wrapped.__qaWrapped = true;
      proto[method] = wrapped;
    }
  };

  patchBase('createMediaElementSource', orig => function (element) {
    const node = orig.call(this, element);
    const own = audit.qaMode > 0;
    audit.counts.mediaElementSources++;
    const rec = {
      kind: 'mediaElement',
      weak: new WeakRef(node),
      own,
      trackIds: trackIdsOf(element?.srcObject),
      elementWeak: element ? new WeakRef(element) : null,
      gainWeak: null,
      ctxWeak: new WeakRef(this),
      createdAt: performance.now(),
      disconnected: false,
    };
    audit.sourceRecords.push(rec);
    audit.sourceNodeMeta.set(node, rec);
    return node;
  });

  patchBase('createMediaStreamSource', orig => function (stream) {
    const node = orig.call(this, stream);
    const own = audit.qaMode > 0;
    audit.counts.mediaStreamSources++;
    const rec = {
      kind: 'stream',
      weak: new WeakRef(node),
      own,
      trackIds: trackIdsOf(stream),
      elementWeak: null,
      gainWeak: null,
      ctxWeak: new WeakRef(this),
      createdAt: performance.now(),
      disconnected: false,
    };
    audit.sourceRecords.push(rec);
    audit.sourceNodeMeta.set(node, rec);
    return node;
  });

  patchBase('createGain', orig => function () {
    const node = orig.call(this);
    const own = audit.qaMode > 0;
    if (own) audit.ownNodes.add(node);
    audit.counts.gains++;
    const rec = { weak: new WeakRef(node), own, createdAt: performance.now(), disconnected: false };
    audit.gainRecords.push(rec);
    audit.gainNodeMeta.set(node, rec);
    return node;
  });

  patchBase('createDynamicsCompressor', orig => function () {
    const node = orig.call(this);
    audit.counts.compressors++;
    return node;
  });

  patchBase('createAnalyser', orig => function () {
    const node = orig.call(this);
    if (audit.qaMode > 0) audit.ownNodes.add(node);
    audit.counts.analysers++;
    return node;
  });

  patchBase('createOscillator', orig => function () {
    const node = orig.call(this);
    if (audit.qaMode > 0) audit.ownNodes.add(node);
    audit.counts.oscillators++;
    return node;
  });

  patchBase('createMediaStreamDestination', orig => function () {
    const node = orig.call(this);
    const own = audit.qaMode > 0;
    if (own) audit.ownNodes.add(node);
    audit.counts.mediaStreamDestinations++;
    const rec = { weak: new WeakRef(node), own, createdAt: performance.now(), disconnected: false };
    audit.destinationRecords.push(rec);
    return node;
  });

  // --- Graph observation: source -> route gain edges + BFS-able edge map ---
  const AudioNodeProto = window.AudioNode?.prototype;
  if (AudioNodeProto) {
    const origConnect = AudioNodeProto.connect;
    AudioNodeProto.connect = function (dest, ...rest) {
      const result = origConnect.call(this, dest, ...rest);
      audit.counts.connect++;
      try {
        const meta = audit.sourceNodeMeta.get(this);
        if (meta) {
          if (meta.kind === 'mediaElement') {
            const element = meta.elementWeak?.deref();
            const ids = trackIdsOf(element?.srcObject);
            if (ids.length) meta.trackIds = ids;
          }
          if (window.GainNode && dest instanceof window.GainNode) {
            meta.gainWeak = new WeakRef(dest);
            meta.gainCreatedAt = performance.now();
          }
        }
        if (dest && (typeof dest === 'object' || typeof dest === 'function')) {
          let set = audit.edges.get(this);
          if (!set) {
            set = new Set();
            audit.edges.set(this, set);
          }
          set.add(dest);
        }
        if (window.AudioDestinationNode && dest instanceof window.AudioDestinationNode && this.context) {
          audit.destinationSources.push({ from: new WeakRef(this), ctx: new WeakRef(this.context), own: audit.qaMode > 0, at: performance.now() });
        }
      } catch {}
      return result;
    };
    const origDisconnect = AudioNodeProto.disconnect;
    AudioNodeProto.disconnect = function (...args) {
      const result = origDisconnect.apply(this, args);
      audit.counts.disconnect++;
      try {
        const sm = audit.sourceNodeMeta.get(this);
        if (sm) sm.disconnected = true;
        const gm = audit.gainNodeMeta.get(this);
        if (gm) gm.disconnected = true;
      } catch {}
      return result;
    };
  }

  // --- setSinkId fault injection (only rejects when a test enables sinkBehavior) ---
  const patchSink = (proto, kind) => {
    if (!proto || typeof proto.setSinkId !== 'function') return;
    const orig = proto.setSinkId;
    proto.setSinkId = function (sink) {
      const behavior = audit.sinkBehavior;
      const entry = {
        kind,
        sink: sink === undefined ? '(undefined)' : String(sink),
        at: performance.now(),
        injected: false,
        ok: null,
        error: null,
      };
      audit.sinkCalls.push(entry);
      if (behavior && (behavior.rejectAll || (behavior.rejectNonEmpty && String(sink) !== ''))) {
        entry.injected = true;
        entry.ok = false;
        entry.error = 'NotFoundError';
        return Promise.reject(new DOMException('QA injected setSinkId failure', 'NotFoundError'));
      }
      return orig.call(this, sink).then(
        value => { entry.ok = true; return value; },
        error => { entry.ok = false; entry.error = (error && error.name) || String(error); throw error; },
      );
    };
  };
  patchSink(window.AudioContext && window.AudioContext.prototype, 'context');
  patchSink(window.HTMLMediaElement && window.HTMLMediaElement.prototype, 'element');

  // --- play() fault injection (only rejects when a test enables playBehavior) ---
  if (window.HTMLMediaElement && typeof HTMLMediaElement.prototype.play === 'function') {
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      const behavior = audit.playBehavior;
      let inject = false;
      if (behavior && behavior.remaining > 0) {
        if (!behavior.target || behavior.target === this) {
          inject = true;
          behavior.remaining--;
        }
      }
      const entry = { at: performance.now(), injected: inject, result: null };
      audit.playCalls.push(entry);
      if (inject) {
        const name = behavior.name || 'NotAllowedError';
        entry.result = name;
        return Promise.reject(new DOMException('QA injected play failure', name));
      }
      const promise = origPlay.call(this);
      if (promise && typeof promise.then === 'function') {
        promise.then(
          () => { entry.result = 'ok'; },
          error => { entry.result = (error && error.name) || String(error); },
        );
      }
      return promise;
    };
  }

  // --- Context lifecycle event log (resume/suspend/close) ---
  if (window.AudioContext) {
    for (const op of ['resume', 'suspend', 'close']) {
      const orig = AudioContext.prototype[op];
      if (typeof orig !== 'function') continue;
      AudioContext.prototype[op] = function (...args) {
        audit.ctxEvents.push({ op, at: performance.now(), target: new WeakRef(this) });
        return orig.apply(this, args);
      };
    }
  }

  // --- AudioWorklet.addModule calls, tied to the owning AudioContext id (for rejoin/mic regressions) ---
  if (window.AudioWorklet && typeof AudioWorklet.prototype.addModule === 'function') {
    const origAddModule = AudioWorklet.prototype.addModule;
    AudioWorklet.prototype.addModule = function (url, ...rest) {
      const entry = {
        url: String(url), at: performance.now(), own: audit.qaMode > 0,
        ok: null, error: null, ctxId: null, ctxCreatedAt: null, ctxState: null,
      };
      try {
        for (const meta of audit.contexts) {
          const c = meta.weak.deref();
          if (!c) continue;
          let aw = null;
          try { aw = c.audioWorklet; } catch {}
          if (aw === this) { entry.ctxId = meta.id; entry.ctxCreatedAt = meta.createdAt; entry.ctxState = c.state; break; }
        }
      } catch {}
      audit.addModuleCalls.push(entry);
      const promise = origAddModule.call(this, url, ...rest);
      if (promise && typeof promise.then === 'function') {
        promise.then(
          () => { entry.ok = true; },
          error => { entry.ok = false; entry.error = (error && error.name) || String(error); },
        );
      }
      return promise;
    };
  }

  // ======================= QA page helpers =======================
  let toneSeq = 0;
  const qa = {
    _tones: new Map(),
    _taps: new Map(),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    trackOf(id) {
      return qa._tones.get(id)?.track || null;
    },

    async makeTone({ freq = 440, amp = 0.05, channelCount = 2, tag = 'tone' } = {}) {
      audit.qaMode++;
      try {
        // One shared QA source AudioContext keeps resource use low for 30-member tests.
        let ctx = qa._toneCtx;
        if (!ctx || ctx.state === 'closed') {
          ctx = qa._toneCtx = new AudioContext({ latencyHint: 'interactive' });
          await ctx.resume();
        }
        const osc = ctx.createOscillator();
        osc.frequency.value = freq;
        const gain = ctx.createGain();
        gain.gain.value = amp;
        const dest = ctx.createMediaStreamDestination();
        try {
          dest.channelCount = channelCount;
          dest.channelCountMode = 'explicit';
        } catch {}
        const monitor = ctx.createAnalyser();
        monitor.fftSize = 2048;
        osc.connect(gain);
        gain.connect(monitor);
        monitor.connect(dest);
        osc.start();
        const track = dest.stream.getAudioTracks()[0];
        const id = 'tone-' + (++toneSeq);
        qa._tones.set(id, { id, tag, ctx, osc, gain, dest, monitor, track, stream: dest.stream });
        return { id, trackId: track.id, tag, channelCount: track.getSettings?.().channelCount, sampleRate: ctx.sampleRate };
      } finally {
        audit.qaMode--;
      }
    },

    async measureTone(id, ms = 300) {
      const tone = qa._tones.get(id);
      if (!tone) return { error: 'tone not found: ' + id };
      const buf = new Float32Array(tone.monitor.fftSize);
      let peak = 0, sum = 0, n = 0;
      const end = performance.now() + ms;
      while (performance.now() < end) {
        tone.monitor.getFloatTimeDomainData(buf);
        for (const value of buf) {
          sum += value * value;
          n++;
          if (Math.abs(value) > peak) peak = Math.abs(value);
        }
        await qa.sleep(25);
      }
      return { rms: Math.sqrt(sum / Math.max(1, n)), peak, state: tone.ctx.state };
    },

    stopTone(id) {
      const tone = qa._tones.get(id);
      if (!tone) return false;
      qa._tones.delete(id);
      for (const key of [...qa._taps.keys()]) {
        if (qa._taps.get(key)?.trackId === tone.track.id) qa.releaseTap(key);
      }
      try { tone.osc.stop(); } catch {}
      try { tone.track.stop(); } catch {}
      if (qa._tones.size === 0 && qa._toneCtx) {
        const shared = qa._toneCtx;
        qa._toneCtx = null;
        try { shared.close(); } catch {}
      }
      return true;
    },

    stopAllTones() {
      for (const id of [...qa._tones.keys()]) qa.stopTone(id);
      return qa._tones.size;
    },

    _latestSource(trackId) {
      for (let i = audit.sourceRecords.length - 1; i >= 0; i--) {
        const rec = audit.sourceRecords[i];
        if (!rec.own && !rec.disconnected && rec.trackIds.includes(trackId)) return rec;
      }
      return null;
    },

    _sourceFor(trackId) {
      for (let i = audit.sourceRecords.length - 1; i >= 0; i--) {
        const rec = audit.sourceRecords[i];
        if (!rec.own && rec.trackIds.includes(trackId) && rec.weak.deref()) return rec;
      }
      return null;
    },

    // Attach an AnalyserNode tap to the real route GainNode (via observed source->gain edge).
    // The tap branch ends in a zero-gain node -> destination so it is pulled silently and
    // never alters the app's gain routing.
    tapTrack(trackId, { fftSize = 2048 } = {}) {
      if (qa._taps.has(trackId)) {
        const existing = qa._taps.get(trackId);
        return { ok: true, existing: true, gainValue: existing.gain.gain.value };
      }
      const rec = qa._latestSource(trackId);
      if (!rec) return { ok: false, error: 'no active app source node for track ' + trackId };
      const gain = rec.gainWeak?.deref();
      const ctx = rec.ctxWeak?.deref();
      if (!gain || !ctx) return { ok: false, error: 'route gain or context gone for track ' + trackId };
      audit.qaMode++;
      try {
        const an = ctx.createAnalyser();
        an.fftSize = fftSize;
        const zero = ctx.createGain();
        zero.gain.value = 0;
        gain.connect(an);
        an.connect(zero);
        zero.connect(ctx.destination);
        qa._taps.set(trackId, { an, zero, gain, ctx, trackId, sourceKind: rec.kind });
        return { ok: true, gainValue: gain.gain.value, sampleRate: ctx.sampleRate, sourceKind: rec.kind };
      } catch (error) {
        return { ok: false, error: String(error) };
      } finally {
        audit.qaMode--;
      }
    },

    releaseTap(trackId) {
      const tap = qa._taps.get(trackId);
      if (!tap) return false;
      qa._taps.delete(trackId);
      try { tap.an.disconnect(); } catch {}
      try { tap.zero.disconnect(); } catch {}
      return true;
    },

    releaseAllTaps() {
      for (const key of [...qa._taps.keys()]) qa.releaseTap(key);
      return qa._taps.size;
    },

    // Master analyser taps: bus output (pre-limiter), audioLimiter output, and the real
    // final app node feeding outputCtx.destination (normally the limiter; with the v15
    // outputGuard safety WaveShaper it is that guard). Silent zero-gain branches only.
    tapMaster() {
      const dbg = window.soundIsleAudioDebug || {};
      const bus = dbg.audioBus, limiter = dbg.audioLimiter, ctx = dbg.outputCtx;
      if (!bus || !limiter || !ctx) return { ok: false, error: 'no master bus/limiter/outputCtx' };
      if (qa._master) return { ok: true, existing: true };
      audit.qaMode++;
      try {
        let finalNode = limiter, finalSource = limiter.constructor?.name || 'DynamicsCompressorNode';
        for (let i = audit.destinationSources.length - 1; i >= 0; i--) {
          const entry = audit.destinationSources[i];
          if (entry.own) continue;
          const entryCtx = entry.ctx.deref(), entryFrom = entry.from.deref();
          if (entryCtx === ctx && entryFrom) {
            finalNode = entryFrom;
            finalSource = entryFrom.constructor?.name || 'AudioNode';
            break;
          }
        }
        const pre = ctx.createAnalyser(); pre.fftSize = 2048;
        const lim = ctx.createAnalyser(); lim.fftSize = 2048;
        const post = ctx.createAnalyser(); post.fftSize = 2048;
        const z1 = ctx.createGain(); z1.gain.value = 0;
        const z2 = ctx.createGain(); z2.gain.value = 0;
        const z3 = ctx.createGain(); z3.gain.value = 0;
        bus.connect(pre); pre.connect(z1); z1.connect(ctx.destination);
        limiter.connect(lim); lim.connect(z2); z2.connect(ctx.destination);
        finalNode.connect(post); post.connect(z3); z3.connect(ctx.destination);
        qa._master = { pre, lim, post, z1, z2, z3, bus, limiter, finalNode, finalSource, ctx };
        const guard = dbg.outputGuard || null;
        return {
          ok: true, sampleRate: ctx.sampleRate, finalSource,
          finalIsLimiter: finalNode === limiter,
          outputGuardPresent: !!guard,
          outputGuardType: guard ? (guard.constructor?.name || typeof guard) : null,
          finalNodeIsGuard: !!guard && finalNode === guard,
          limiter: { threshold: limiter.threshold.value, knee: limiter.knee.value, ratio: limiter.ratio.value, attack: limiter.attack.value, release: limiter.release.value },
        };
      } catch (error) {
        return { ok: false, error: String(error) };
      } finally {
        audit.qaMode--;
      }
    },

    async measureMaster(ms = 1200) {
      const m = qa._master;
      if (!m) return { error: 'no master tap; call __qa.tapMaster() first' };
      const a = new Float32Array(m.pre.fftSize), b = new Float32Array(m.lim.fftSize), c = new Float32Array(m.post.fftSize);
      let prePeak = 0, preSum = 0, limPeak = 0, limSum = 0, finPeak = 0, finSum = 0, n = 0;
      let minReduction = 0, prePeakAt = 0, finPeakAt = 0;
      const start = performance.now(), end = start + ms;
      while (performance.now() < end) {
        m.pre.getFloatTimeDomainData(a);
        m.lim.getFloatTimeDomainData(b);
        m.post.getFloatTimeDomainData(c);
        for (let i = 0; i < a.length; i++) {
          const x = a[i], y = b[i], z = c[i];
          const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
          if (ax > prePeak) { prePeak = ax; prePeakAt = performance.now() - start; }
          if (ay > limPeak) limPeak = ay;
          if (az > finPeak) { finPeak = az; finPeakAt = performance.now() - start; }
          preSum += x * x; limSum += y * y; finSum += z * z; n++;
        }
        try { const red = m.limiter.reduction; if (red < minReduction) minReduction = red; } catch {}
        await qa.sleep(16);
      }
      const finRms = Math.sqrt(finSum / Math.max(1, n));
      return {
        ms: Math.round(performance.now() - start), samples: n,
        prePeak, preRms: Math.sqrt(preSum / Math.max(1, n)),
        limiterPeak: limPeak, limiterRms: Math.sqrt(limSum / Math.max(1, n)),
        finalPeak: finPeak, finalRms: finRms,
        // Backwards-compatible aliases: "post" = final guard/master output
        postPeak: finPeak, postRms: finRms,
        limiterPeakRatio: prePeak > 1e-9 ? limPeak / prePeak : null,
        limiterRmsRatio: preSum > 1e-9 ? Math.sqrt(limSum / preSum) : null,
        finalPeakRatio: prePeak > 1e-9 ? finPeak / prePeak : null,
        finalRmsRatio: preSum > 1e-9 ? Math.sqrt(finSum / preSum) : null,
        limiterReductionDbMin: minReduction,
        prePeakAtMs: Math.round(prePeakAt), finalPeakAtMs: Math.round(finPeakAt),
        finalSource: m.finalSource, contextState: m.ctx.state,
      };
    },

    releaseMaster() {
      const m = qa._master;
      if (!m) return false;
      qa._master = null;
      for (const key of ['pre', 'lim', 'post', 'z1', 'z2', 'z3']) { try { m[key].disconnect(); } catch {} }
      return true;
    },

    async measureTrack(trackId, ms = 400) {
      const tap = qa._taps.get(trackId);
      if (!tap) return { error: 'no tap for track ' + trackId };
      const buf = new Float32Array(tap.an.fftSize);
      let peak = 0, sum = 0, n = 0;
      const end = performance.now() + ms;
      while (performance.now() < end) {
        tap.an.getFloatTimeDomainData(buf);
        for (const value of buf) {
          sum += value * value;
          n++;
          if (Math.abs(value) > peak) peak = Math.abs(value);
        }
        await qa.sleep(25);
      }
      return { rms: Math.sqrt(sum / Math.max(1, n)), peak, gainValue: tap.gain.gain.value, contextState: tap.ctx.state };
    },

    measureTracks(trackIds, ms = 400) {
      return Promise.all(trackIds.map(id => qa.measureTrack(id, ms)));
    },

    // Adds a synthetic remote peer (if needed), a synthetic tone track and attaches it
    // to the real app route via the app's own attach() function.
    async attachTone(peerId, kind, { freq = 440, amp = 0.05, peer = {} } = {}) {
      let p = peers.get(peerId);
      if (!p) {
        receive({
          t: 'peer',
          info: {
            id: peerId, avatar: 0, name: peerId, ch: 0,
            mic: kind === 'mic', screen: kind === 'sound', sound: kind === 'sound',
            ptt: false, deaf: false, ...peer,
          },
        });
        p = peers.get(peerId);
      }
      const tone = await qa.makeTone({ freq, amp, tag: `${peerId}-${kind}` });
      attach(p, kind, qa.trackOf(tone.id));
      return { peerId, kind, toneId: tone.id, trackId: tone.trackId, freq, amp };
    },

    anchorState(peerId, kind) {
      const p = peers.get(peerId);
      const a = p?.audios?.[kind];
      if (!a) return null;
      return {
        paused: a.paused, muted: a.muted, volume: a.volume, currentTime: a.currentTime,
        readyState: a.readyState, connected: a.isConnected, srcObject: !!a.srcObject,
        loop: a.loop,
        trackIds: (a.srcObject?.getAudioTracks?.() || []).map(t => t.id),
      };
    },

    async readDiagUi() {
      const modal = document.getElementById('modal');
      if (!modal.open) document.getElementById('settings').click();
      await qa.sleep(300);
      const text = document.getElementById('audioDiagText')?.textContent || '';
      const beta = document.getElementById('audioBeta')?.textContent || '';
      const section = document.getElementById('audioDiag');
      const visible = !!section && section.offsetParent !== null && !section.hidden;
      if (modal.open) document.getElementById('close').click();
      await qa.sleep(80);
      return { text, beta, visible, textLength: text.length };
    },

    // BFS over the observed real WebAudio graph from the route gain to the destination.
    // QA-owned tap branches are skipped.
    routeInfo(trackId) {
      const rec = qa._sourceFor(trackId);
      if (!rec) return null;
      const gain = rec.gainWeak?.deref();
      const ctx = rec.ctxWeak?.deref();
      const paths = [];
      if (gain) {
        const seen = new Set([gain]);
        const queue = [[gain, [gain.constructor.name]]];
        let steps = 0;
        while (queue.length && steps++ < 200) {
          const [node, chain] = queue.shift();
          const dests = audit.edges.get(node);
          if (!dests) continue;
          for (const dest of dests) {
            if (!dest || typeof dest !== 'object') continue;
            let isNode = false;
            try { isNode = dest instanceof AudioNode; } catch {}
            if (!isNode || audit.ownNodes.has(dest)) continue;
            const name = dest.constructor?.name || 'AudioNode';
            if (window.AudioDestinationNode && dest instanceof window.AudioDestinationNode) {
              paths.push([...chain, name].join(' -> '));
              continue;
            }
            if (seen.has(dest)) continue;
            seen.add(dest);
            queue.push([dest, [...chain, name]]);
          }
        }
      }
      return {
        kind: rec.kind,
        trackIds: rec.trackIds,
        sourceCreatedAt: rec.createdAt,
        sourceDisconnected: rec.disconnected,
        gainValue: gain ? gain.gain.value : null,
        gainDisconnected: gain ? (audit.gainNodeMeta.get(gain)?.disconnected ?? null) : null,
        contextState: ctx ? ctx.state : null,
        paths,
      };
    },

    audioElements() {
      return [...document.querySelectorAll('#audios audio')].map((a, index) => {
        const tracks = a.srcObject?.getAudioTracks?.() || [];
        return {
          index,
          paused: a.paused,
          currentTime: a.currentTime,
          muted: a.muted,
          volume: a.volume,
          readyState: a.readyState,
          ended: a.ended,
          loop: a.loop,
          connected: a.isConnected,
          trackIds: tracks.map(t => t.id),
          trackStates: tracks.map(t => ({ id: t.id, readyState: t.readyState, muted: t.muted, enabled: t.enabled })),
        };
      });
    },

    // Enable/disable setSinkId rejection. rejectNonEmpty simulates a vanished device:
    // non-empty sink requests reject NotFoundError, default '' still works.
    setSinkBehavior(behavior) {
      audit.sinkBehavior = behavior || null;
      return audit.sinkBehavior;
    },

    rejectNextPlay(trackId, { name = 'NotAllowedError', count = 1 } = {}) {
      const element = [...document.querySelectorAll('#audios audio')].find(a =>
        (a.srcObject?.getAudioTracks?.() || []).some(t => t.id === trackId));
      if (!element) return { ok: false, error: 'audio element not found for track ' + trackId };
      audit.playBehavior = { target: element, remaining: count, name };
      return { ok: true, name, count };
    },

    rejectPlayForElement(tag, { name = 'NotAllowedError' } = {}) {
      const element = document.querySelector(`#audios audio[data-qa-tag="${tag}"]`);
      if (!element) return { ok: false, error: 'tagged audio element not found: ' + tag };
      audit.playBehavior = { target: element, remaining: 1, name };
      return { ok: true, name };
    },

    clearPlayBehavior() {
      audit.playBehavior = null;
      return true;
    },

    clearSinkBehavior() {
      audit.sinkBehavior = null;
      return true;
    },

    snapshot() {
      const alive = records => records.map(r => r.weak.deref()).filter(Boolean);
      const appSources = audit.sourceRecords.filter(r => !r.own);
      const appGains = audit.gainRecords.filter(r => !r.own);
      const appDests = audit.destinationRecords.filter(r => !r.own);
      return {
        counts: { ...audit.counts },
        contexts: audit.contexts.map(c => ({
          id: c.id,
          own: c.own,
          latencyHint: c.latencyHint,
          state: c.weak.deref()?.state ?? 'collected',
        })),
        appContextsAlive: audit.contexts.filter(c => !c.own && c.weak.deref()).map(c => c.weak.deref().state),
        appSourcesCreated: appSources.length,
        appSourcesAlive: alive(appSources).length,
        appSourcesDisconnected: appSources.filter(r => r.disconnected).length,
        appSourceKinds: appSources.reduce((acc, r) => { acc[r.kind] = (acc[r.kind] || 0) + 1; return acc; }, {}),
        sourceDetails: appSources.map(r => ({
          kind: r.kind,
          trackIds: r.trackIds,
          hasRouteGain: !!r.gainWeak,
          disconnected: r.disconnected,
          alive: !!r.weak.deref(),
        })),
        appGainsCreated: appGains.length,
        appGainsAlive: alive(appGains).length,
        appGainsDisconnected: appGains.filter(r => r.disconnected).length,
        appDestinationsCreated: appDests.length,
        appDestinationsAlive: alive(appDests).length,
        sinkCalls: audit.sinkCalls.map(e => ({ kind: e.kind, sink: e.sink, injected: e.injected, ok: e.ok, error: e.error, at: e.at })),
        playCalls: audit.playCalls.map(e => ({ injected: e.injected, result: e.result, at: e.at })),
        addModuleCalls: audit.addModuleCalls.map(e => ({ url: e.url, at: e.at, ok: e.ok, error: e.error, own: e.own, ctxId: e.ctxId, ctxCreatedAt: e.ctxCreatedAt, ctxState: e.ctxState })),
        ctxEvents: audit.ctxEvents.map(e => ({ op: e.op, state: e.target.deref()?.state ?? 'collected', at: e.at })),
        errors: audit.errors.slice(-10),
      };
    },
  };
  window.__qa = qa;
})();
