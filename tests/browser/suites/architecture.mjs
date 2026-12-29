// Evidence suite: real Chrome MediaElementSource vs MediaStreamSource on
// MediaStream-backed elements, using synthetic WebAudio tracks, a WAV control,
// and a genuine local RTCPeerConnection loopback remote track.
// No site/app code is involved here.
export default {
  id: 'architecture',
  title: '证据：MediaElementSource 对 MediaStream 静音 vs MediaStreamSource+锚点可听（合成音轨 + 本地 P2P 远端轨道 + WAV 对照）',
  tags: [
    '真实 Chrome 中执行（WebAudio/RTCPeerConnection/Opus 本地 loopback）',
    '合成音频（oscillator→MediaStreamDestination；WAV blob）',
    '本地 P2P loopback 远端轨道（真实 RTCPeerConnection，未经 SFU）',
  ],
  async run(ctx) {
    const { recorder: r, callPageFn } = ctx;
    const page = await ctx.openPlainPage();
    const data = await callPageFn(page, async () => {
      const sleep = ms => new Promise(res => setTimeout(res, ms));
      async function measure(an, ms = 350) {
        const buf = new Float32Array(an.fftSize);
        let peak = 0, sum = 0, n = 0;
        const end = performance.now() + ms;
        while (performance.now() < end) {
          an.getFloatTimeDomainData(buf);
          for (const v of buf) { sum += v * v; n++; if (Math.abs(v) > peak) peak = Math.abs(v); }
          await sleep(25);
        }
        return { rms: Math.sqrt(sum / Math.max(1, n)), peak };
      }
      async function makeTone(freq = 440, amp = 0.05) {
        const src = new AudioContext({ latencyHint: 'interactive' });
        await src.resume();
        const osc = src.createOscillator(); osc.frequency.value = freq;
        const gain = src.createGain(); gain.gain.value = amp;
        const dest = src.createMediaStreamDestination();
        const monitor = src.createAnalyser(); monitor.fftSize = 2048;
        osc.connect(gain); gain.connect(monitor); monitor.connect(dest); osc.start();
        return { src, osc, gain, dest, monitor, track: dest.stream.getAudioTracks()[0], stream: dest.stream };
      }
      const out = {
        userAgent: navigator.userAgent,
        headlessUa: /HeadlessChrome/.test(navigator.userAgent),
        visibility: document.visibilityState,
        secureContext: isSecureContext,
      };
      // 1) Synthetic WebAudio track -> <audio> -> MediaElementSource
      const local = await makeTone(440, 0.05);
      const elLocal = new Audio();
      elLocal.srcObject = local.stream;
      document.body.append(elLocal);
      const outCtx = new AudioContext({ latencyHint: 'interactive' });
      await outCtx.resume();
      const meLocal = outCtx.createMediaElementSource(elLocal);
      const anLocal = outCtx.createAnalyser(); anLocal.fftSize = 2048;
      meLocal.connect(anLocal); anLocal.connect(outCtx.destination);
      await elLocal.play();
      await sleep(650);
      const localME = await measure(anLocal, 400);
      const localTone = await measure(local.monitor, 250);
      out.localMediaElementSource = {
        rms: localME.rms,
        peak: localME.peak,
        elementPaused: elLocal.paused,
        elementCurrentTime: elLocal.currentTime,
        elementReadyState: elLocal.readyState,
      };
      out.localTone = { rms: localTone.rms, peak: localTone.peak };
      // 2) Control: WAV blob -> <audio> -> MediaElementSource
      let wav = { rms: 0, peak: 0, elementPaused: true, elementCurrentTime: 0 };
      {
        const sr = 48000, dur = 1.2, buf = new ArrayBuffer(44 + dur * sr * 2), dv = new DataView(buf);
        const w = (offset, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(offset + i, s.charCodeAt(i)); };
        w(0, 'RIFF'); dv.setUint32(4, 36 + dur * sr * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
        dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
        dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
        w(36, 'data'); dv.setUint32(40, dur * sr * 2, true);
        for (let i = 0; i < dur * sr; i++) dv.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * 440 * i / sr) * 0.2 * 32767), true);
        const url = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
        const a = new Audio(url); a.loop = true; document.body.append(a);
        const ac = new AudioContext({ latencyHint: 'interactive' }); await ac.resume();
        const node = ac.createMediaElementSource(a);
        const an = ac.createAnalyser(); an.fftSize = 2048;
        node.connect(an); an.connect(ac.destination);
        await a.play(); await sleep(600);
        const measured = await measure(an, 400);
        wav = { rms: measured.rms, peak: measured.peak, elementPaused: a.paused, elementCurrentTime: a.currentTime };
        a.pause(); a.remove(); URL.revokeObjectURL(url); await ac.close();
      }
      out.wavMediaElementSource = wav;
      // 3) Same synthetic stream -> muted anchor + createMediaStreamSource
      const anchorLocal = new Audio();
      anchorLocal.srcObject = local.stream;
      anchorLocal.muted = true;
      anchorLocal.volume = 1;
      document.body.append(anchorLocal);
      await anchorLocal.play();
      const anLocalMss = outCtx.createAnalyser(); anLocalMss.fftSize = 2048;
      const mssLocal = outCtx.createMediaStreamSource(local.stream);
      mssLocal.connect(anLocalMss); anLocalMss.connect(outCtx.destination);
      await sleep(450);
      const localMss = await measure(anLocalMss, 400);
      out.localStreamSource = {
        rms: localMss.rms,
        peak: localMss.peak,
        anchorMuted: anchorLocal.muted,
        anchorPaused: anchorLocal.paused,
        anchorCurrentTime: anchorLocal.currentTime,
      };
      // 4) Genuine remote WebRTC track via local RTCPeerConnection loopback
      let remote = null;
      try {
        const src = await makeTone(550, 0.05);
        const pc1 = new RTCPeerConnection({ iceServers: [] });
        const pc2 = new RTCPeerConnection({ iceServers: [] });
        pc1.onicecandidate = e => { if (e.candidate) pc2.addIceCandidate(e.candidate).catch(() => {}); };
        pc2.onicecandidate = e => { if (e.candidate) pc1.addIceCandidate(e.candidate).catch(() => {}); };
        const remotePromise = new Promise(resolve => {
          pc2.ontrack = e => resolve({ track: e.track, stream: e.streams[0] || new MediaStream([e.track]) });
        });
        pc1.addTrack(src.track, new MediaStream([src.track]));
        const offer = await pc1.createOffer(); await pc1.setLocalDescription(offer);
        await pc2.setRemoteDescription(offer);
        const answer = await pc2.createAnswer(); await pc2.setLocalDescription(answer);
        await pc1.setRemoteDescription(answer);
        const t0 = Date.now();
        while (Date.now() - t0 < 6000 && (pc1.connectionState !== 'connected' || pc2.connectionState !== 'connected')) await sleep(50);
        const remoteTrack = await Promise.race([remotePromise, new Promise((_, reject) => setTimeout(() => reject(new Error('no remote track')), 4000))]);
        // 4a) remote <audio> + MediaElementSource
        const elRemote = new Audio(); elRemote.srcObject = remoteTrack.stream; document.body.append(elRemote);
        const acRemote = new AudioContext({ latencyHint: 'interactive' }); await acRemote.resume();
        const meRemote = acRemote.createMediaElementSource(elRemote);
        const anRemote = acRemote.createAnalyser(); anRemote.fftSize = 2048;
        meRemote.connect(anRemote); anRemote.connect(acRemote.destination);
        await elRemote.play(); await sleep(700);
        const remoteME = await measure(anRemote, 400);
        // 4b) remote muted anchor + createMediaStreamSource
        const anchorRemote = new Audio(); anchorRemote.srcObject = remoteTrack.stream; anchorRemote.muted = true; anchorRemote.volume = 1;
        document.body.append(anchorRemote); await anchorRemote.play();
        const anRemoteMss = acRemote.createAnalyser(); anRemoteMss.fftSize = 2048;
        const mssRemote = acRemote.createMediaStreamSource(remoteTrack.stream);
        mssRemote.connect(anRemoteMss); anRemoteMss.connect(acRemote.destination);
        await sleep(450);
        const remoteMss = await measure(anRemoteMss, 400);
        const stats = [];
        for (const s of (await pc2.getStats()).values()) {
          if (s.type === 'inbound-rtp' && s.kind === 'audio') {
            stats.push({ packetsReceived: s.packetsReceived ?? null, bytesReceived: s.bytesReceived ?? null, audioLevel: s.audioLevel ?? null, channels: s.channels ?? null });
          }
        }
        remote = {
          pcStates: { pc1: pc1.connectionState, pc2: pc2.connectionState },
          remoteTrackReadyState: remoteTrack.track.readyState,
          remoteTrackSettings: remoteTrack.track.getSettings?.() || {},
          mediaElementSource: {
            rms: remoteME.rms, peak: remoteME.peak,
            elementPaused: elRemote.paused, elementCurrentTime: elRemote.currentTime, elementReadyState: elRemote.readyState,
          },
          streamSource: {
            rms: remoteMss.rms, peak: remoteMss.peak,
            anchorMuted: anchorRemote.muted, anchorPaused: anchorRemote.paused, anchorCurrentTime: anchorRemote.currentTime,
          },
          inboundStats: stats,
          inboundPackets: stats[0]?.packetsReceived ?? null,
          inboundAudioLevel: stats[0]?.audioLevel ?? null,
        };
        // cleanup remote + local graphs
        src.osc.stop(); src.track.stop();
        elRemote.pause(); elRemote.remove(); anchorRemote.pause(); anchorRemote.remove();
        await acRemote.close(); pc1.close(); pc2.close(); await src.src.close();
      } catch (error) {
        remote = { error: `${error?.name || 'Error'}: ${error?.message || error}` };
      }
      out.remoteWebRtcLoopback = remote;
      // cleanup synthetic local graphs
      local.osc.stop(); local.track.stop();
      elLocal.pause(); elLocal.remove(); anchorLocal.pause(); anchorLocal.remove();
      await outCtx.close(); await local.src.close();
      out.measurements = {
        localMediaElementSourceRms: localME.rms,
        localMediaElementCurrentTime: out.localMediaElementSource.elementCurrentTime,
        localToneRms: localTone.rms,
        localStreamSourceRms: localMss.rms,
        wavMediaElementSourceRms: wav.rms,
        remoteMediaElementSourceRms: remote?.mediaElementSource?.rms ?? null,
        remoteStreamSourceRms: remote?.streamSource?.rms ?? null,
        remoteInboundAudioLevel: remote?.inboundAudioLevel ?? null,
        remoteInboundPackets: remote?.inboundPackets ?? null,
      };
      return out;
    });

    const m = data.measurements || {};
    r.evidence('measurements', m);
    r.evidence('localMediaElementSource', data.localMediaElementSource);
    r.evidence('localTone', data.localTone);
    r.evidence('localStreamSource', data.localStreamSource);
    r.evidence('wavMediaElementSource', data.wavMediaElementSource);
    r.evidence('remoteWebRtcLoopback', data.remoteWebRtcLoopback);
    r.evidence('environment', { userAgent: data.userAgent, headlessUa: data.headlessUa, visibility: data.visibility });
    r.note('本组不使用 site/app.js；页面只加载 index.html 的站点文件，脚本在页面内构造 WebAudio 与本地 RTCPeerConnection。');
    r.note('本地 P2P loopback 是真实的 RTCPeerConnection + Opus 编解码 + 真实远端 MediaStreamTrack，但未经 SFU、无网络；合成音源为 oscillator。');

    r.ok('页面为真实 Chrome Headless 且文档可见', data.headlessUa && data.visibility === 'visible', `visibility=${data.visibility}`);
    r.above('合成音轨源上下文 RMS > 0.02（证明 WebAudio 音轨本身有信号）', m.localToneRms, 0.02);
    r.below('合成 MediaStream → <audio> → MediaElementSource 输出 RMS ≈ 0（Chrome 静音）', m.localMediaElementSourceRms, 0.0008);
    r.above('对照：WAV blob → <audio> → MediaElementSource 输出 RMS > 0.08（机制本身正常）', m.wavMediaElementSourceRms, 0.08);
    r.above('合成 MediaStream + muted <audio> 锚点 → createMediaStreamSource 输出 RMS > 0.02（可听）', m.localStreamSourceRms, 0.02);
    r.between('锚点 + StreamSource RMS 与源音轨 RMS 比例在 0.7–1.3', m.localStreamSourceRms / m.localToneRms, 0.7, 1.3);
    r.ok('MediaStream 元素仍在播放（paused=false，currentTime>0.3s）', data.localMediaElementSource.elementPaused === false && data.localMediaElementSource.elementCurrentTime > 0.3, `currentTime=${m.localMediaElementCurrentTime}`);
    const remote = data.remoteWebRtcLoopback || {};
    r.ok('本地 P2P loopback 两端连接成功（真实远端 track）', remote.pcStates?.pc1 === 'connected' && remote.pcStates?.pc2 === 'connected', JSON.stringify(remote.pcStates || remote.error || {}));
    r.ok('真实远端轨道有 RTP 收包且 audioLevel > 0.01（远端音频确实在流动）', (remote.inboundPackets ?? 0) > 20 && (remote.inboundAudioLevel ?? 0) > 0.01, `packets=${remote.inboundPackets}, audioLevel=${remote.inboundAudioLevel}`);
    r.below('真实远端轨道 → <audio> → MediaElementSource 输出 RMS ≈ 0（Chrome 静音）', m.remoteMediaElementSourceRms, 0.0008);
    r.above('同一真实远端轨道 + muted 锚点 → createMediaStreamSource 输出 RMS > 0.01（可听）', m.remoteStreamSourceRms, 0.01);
    r.ok('远端 MediaElementSource 元素也在播放（currentTime>0.3s）', remote.mediaElementSource?.elementPaused === false && (remote.mediaElementSource?.elementCurrentTime ?? 0) > 0.3, `currentTime=${remote.mediaElementSource?.elementCurrentTime}`);
    r.ok('远端 muted 锚点处于静音且播放中', remote.streamSource?.anchorMuted === true && remote.streamSource?.anchorPaused === false, JSON.stringify({ muted: remote.streamSource?.anchorMuted, paused: remote.streamSource?.anchorPaused }));
    r.note('开发期额外对照（--mute-audio 去除后）得到相同结论；本验收命令固定使用 --mute-audio。');
  },
};
