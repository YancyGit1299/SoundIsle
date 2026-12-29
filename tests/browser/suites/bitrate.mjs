// 6) Real RTCRtpSender maxBitrate for mic/sound, unchanged screen budget logic,
// stereo evidence that is actually obtainable without an SFU answer, and the
// app's screen-start path (fake getDisplayMedia) calling limit('sound').
export default {
  id: 'bitrate',
  title: '共享声音码率：真实 RTCRtpSender 上 sound=96000 / mic=32000；屏幕档位预算与多人限码率逻辑不变；立体声证据（能力/本端 SDP/声道路径）；共享启动调用 limit(sound)',
  tags: [
    '真实 Chrome 中执行（真实 RTCPeerConnection/RTCRtpSender.getParameters/setParameters、真实 SDP、真实音轨声道与 WebAudio 路径）',
    '合成音频（2 声道 MediaStreamDestination 合成共享声音；canvas.captureStream + 合成音轨作为假屏幕共享源）',
    '故障注入：假 getDisplayMedia（不采集真实屏幕/系统声音）；页面内 receive/attach + 清除 15s 媒体 watchdog（无 SFU、无远端应答 SDP）',
  ],
  async run(ctx) {
    const { recorder: r, callPageFn, delay } = ctx;
    const page = await ctx.openAppPage({ join: true });

    // ---------- A) real senders: mic 32000 / sound 96000; screen quality matrix; budget; fan-out/scaled via real sender ----------
    const a = await callPageFn(page, async () => {
      const pick = sender => {
        try {
          const p = sender.getParameters();
          const e = p.encodings?.[0] || {};
          return { encodingCount: p.encodings?.length ?? 0, maxBitrate: e.maxBitrate ?? null, maxFramerate: e.maxFramerate ?? null, scaleResolutionDownBy: e.scaleResolutionDownBy ?? null, degradationPreference: p.degradationPreference ?? null };
        } catch (e) { return { error: String(e) }; }
      };
      const read = () => ({ mic: pick(senders.mic), sound: pick(senders.sound), screen: pick(senders.screen) });
      const setRaw = async (sender, bitrate) => { const p = sender.getParameters(); p.encodings[0].maxBitrate = bitrate; await sender.setParameters(p); };
      const out = {
        sendersPresent: { mic: senders.mic instanceof RTCRtpSender, sound: senders.sound instanceof RTCRtpSender, screen: senders.screen instanceof RTCRtpSender },
        initial: read(),
      };
      // Set non-app values first so limit() is proven to overwrite real sender parameters.
      try { await setRaw(senders.mic, 96000); await setRaw(senders.sound, 64000); out.afterRaw = read(); } catch (e) { out.rawError = String(e); }
      const calls0 = audioDiagnostics().sharedAudio.soundLimitCalls;
      await limit('mic');
      out.afterMicLimit = read();
      const callsBeforeSound = audioDiagnostics().sharedAudio.soundLimitCalls;
      await limit('sound');
      out.afterSoundLimit = read();
      const callsAfterSound = audioDiagnostics().sharedAudio.soundLimitCalls;
      await limit('sound');
      const callsAfterSound2 = audioDiagnostics().sharedAudio.soundLimitCalls;
      out.soundLimitCalls = { before: calls0, beforeSound: callsBeforeSound, afterSound: callsAfterSound, afterSecondSound: callsAfterSound2 };

      // Screen quality matrix through the real video sender
      try { await setRaw(senders.screen, 64000); } catch {}
      const matrix = [];
      for (const q of ['540', '720', '1080', 'fast', 'full', 'quick', 'ultra']) {
        document.getElementById('quality').value = q;
        document.getElementById('shareScene').value = 'motion';
        await limit('screen');
        matrix.push({ q, ...pick(senders.screen) });
      }
      out.screenMatrix = matrix;
      document.getElementById('quality').value = 'full';
      document.getElementById('shareScene').value = 'text';
      await limit('screen');
      out.textScene = pick(senders.screen);
      document.getElementById('shareScene').value = 'motion';

      // Fan-out / scaled cases through the real video sender using a synthetic tracks.screen state object
      const cases = [
        { label: 'ultra/30viewers', track: { profile: 'ultra', scaled: 0, scene: 'motion', viewers: 30, getSettings: () => ({ height: 1080 }) } },
        { label: 'ultra/20viewers', track: { profile: 'ultra', scaled: 0, scene: 'motion', viewers: 20, getSettings: () => ({ height: 1080 }) } },
        { label: 'full/scaled720/1viewer', track: { profile: 'full', scaled: 720, scene: 'motion', viewers: 1, getSettings: () => ({ height: 1080 }) } },
        { label: '1080profile/scaled540/text', track: { profile: '1080', scaled: 540, scene: 'text', viewers: 1, getSettings: () => ({ height: 1080 }) } },
      ];
      out.senderCases = [];
      for (const c of cases) {
        tracks.screen = c.track;
        try { await limit('screen'); out.senderCases.push({ label: c.label, ...pick(senders.screen) }); }
        catch (e) { out.senderCases.push({ label: c.label, error: String(e) }); }
        delete tracks.screen;
      }
      document.getElementById('quality').value = 'fast';
      document.getElementById('shareScene').value = 'motion';
      await limit('screen');
      out.restored = pick(senders.screen);

      out.pure = {
        budget: SHARE_EGRESS_BUDGET,
        profiles: Object.fromEntries(Object.entries(profiles).map(([k, v]) => [k, { h: v.h, f: v.f, b: v.b, one: screenBitrate(v, 0, 1) }])),
        scaledFull720: screenBitrate(profiles.full, 720, 1),
        scaledFull540: screenBitrate(profiles.full, 540, 1),
        scaledUltra720: screenBitrate(profiles.ultra, 720, 1),
        ultra30: screenBitrate(profiles.ultra, 0, 30),
        full30: screenBitrate(profiles.full, 0, 30),
        fast30: screenBitrate(profiles.fast, 0, 30),
        full20: screenBitrate(profiles.full, 0, 20),
      };
      out.errors = __qa.snapshot().errors;
      return out;
    });
    r.evidence('senders', {
      sendersPresent: a.sendersPresent, initial: a.initial, afterRaw: a.afterRaw, afterMicLimit: a.afterMicLimit,
      afterSoundLimit: a.afterSoundLimit, soundLimitCalls: a.soundLimitCalls, screenMatrix: a.screenMatrix,
      textScene: a.textScene, senderCases: a.senderCases, restored: a.restored, pure: a.pure,
    });
    r.ok('joined 后创建了真实 RTCRtpSender（mic/sound/screen 均为 RTCRtpSender）', a.sendersPresent.mic && a.sendersPresent.sound && a.sendersPresent.screen, JSON.stringify(a.sendersPresent));
    r.ok('真实 sender 初始参数可读（encodings 存在）', a.initial.mic.encodingCount >= 1 && a.initial.sound.encodingCount >= 1 && a.initial.screen.encodingCount >= 1, JSON.stringify(a.initial));
    r.ok('limit("mic") 在真实 RTCRtpSender 上设置 maxBitrate=32000（先写入 96000 作为对照，被覆盖）', a.afterRaw?.mic?.maxBitrate === 96000 && a.afterMicLimit.mic.maxBitrate === 32000, JSON.stringify({ raw: a.afterRaw?.mic?.maxBitrate, after: a.afterMicLimit.mic.maxBitrate }));
    r.ok('limit("sound") 在真实 RTCRtpSender 上设置 maxBitrate=96000（先写入 64000 作为对照，被覆盖）', a.afterRaw?.sound?.maxBitrate === 64000 && a.afterSoundLimit.sound.maxBitrate === 96000, JSON.stringify({ raw: a.afterRaw?.sound?.maxBitrate, after: a.afterSoundLimit.sound.maxBitrate }));
    r.ok('limit("mic") 不增加 soundLimitCalls；limit("sound") 每次 +1', a.soundLimitCalls.beforeSound === a.soundLimitCalls.before && a.soundLimitCalls.afterSound === a.soundLimitCalls.beforeSound + 1 && a.soundLimitCalls.afterSecondSound === a.soundLimitCalls.afterSound + 1, JSON.stringify(a.soundLimitCalls));
    r.equal('audioDiagnostics().sharedAudio 报告 soundMaxBitrate=96000 / micMaxBitrate=32000', `${a.afterSoundLimit.sound.maxBitrate}/${a.afterMicLimit.mic.maxBitrate}`, '96000/32000');

    const expected = { '540': [700000, 15], '720': [1500000, 30], '1080': [3000000, 30], fast: [2800000, 60], full: [4500000, 60], quick: [4000000, 90], ultra: [7000000, 90] };
    for (const row of a.screenMatrix) {
      const [bitrate, framerate] = expected[row.q] || [null, null];
      r.ok(`屏幕档位 ${row.q}：真实 sender maxBitrate=${bitrate}、maxFramerate=${framerate}、scaleResolutionDownBy=1、maintain-framerate`,
        row.maxBitrate === bitrate && row.maxFramerate === framerate && row.scaleResolutionDownBy === 1 && row.degradationPreference === 'maintain-framerate',
        JSON.stringify(row));
    }
    r.ok('文字场景：degradationPreference=maintain-resolution，maxBitrate=4500000（full）、maxFramerate=60', a.textScene.degradationPreference === 'maintain-resolution' && a.textScene.maxBitrate === 4500000 && a.textScene.maxFramerate === 60, JSON.stringify(a.textScene));
    const caseOf = label => a.senderCases.find(c => c.label === label) || {};
    const u30 = caseOf('ultra/30viewers'), u20 = caseOf('ultra/20viewers'), f720 = caseOf('full/scaled720/1viewer'), s540 = caseOf('1080profile/scaled540/text');
    r.ok('多人限码率：ultra 30 观看 → min(7M, 150M/30)=5,000,000（真实 sender）', u30.maxBitrate === 5000000 && u30.maxFramerate === 90 && u30.scaleResolutionDownBy === 1, JSON.stringify(u30));
    r.ok('ultra 20 观看 → 不被预算限制（7,000,000）', u20.maxBitrate === 7000000, JSON.stringify(u20));
    r.ok('full 降分辨率到 720：min(4.5M,3.5M)=3,500,000，scaleResolutionDownBy=1.5（1080/720）', f720.maxBitrate === 3500000 && f720.scaleResolutionDownBy === 1.5 && f720.maxFramerate === 60, JSON.stringify(f720));
    r.ok('1080 档降分辨率到 540：min(3M,2M)=2,000,000，scaleResolutionDownBy=2，文字场景 maintain-resolution', s540.maxBitrate === 2000000 && s540.scaleResolutionDownBy === 2 && s540.maxFramerate === 30 && s540.degradationPreference === 'maintain-resolution', JSON.stringify(s540));
    r.ok('档位恢复 fast 后 sender 回到 2,800,000 / 60fps / maintain-framerate', a.restored.maxBitrate === 2800000 && a.restored.maxFramerate === 60 && a.restored.degradationPreference === 'maintain-framerate', JSON.stringify(a.restored));
    r.ok('屏幕预算纯函数不变：SHARE_EGRESS_BUDGET=150,000,000；各档 b 值与一人观看受限最小相同', a.pure.budget === 150000000 && Object.entries(expected).every(([k, [b]]) => a.pure.profiles[k].one === b), JSON.stringify(a.pure.profiles));
    r.ok('屏幕预算纯函数：scaled/fan-out 计算不变（full@720=3.5M, full@540=2M, ultra@720=3.5M, ultra@30=5M, full@30=4.5M, fast@30=2.8M, full@20=4.5M）',
      a.pure.scaledFull720 === 3500000 && a.pure.scaledFull540 === 2000000 && a.pure.scaledUltra720 === 3500000 && a.pure.ultra30 === 5000000 && a.pure.full30 === 4500000 && a.pure.fast30 === 2800000 && a.pure.full20 === 4500000,
      JSON.stringify(a.pure));
    r.ok('屏幕码率操作无未捕获错误', (a.errors || []).length === 0 && !a.rawError, JSON.stringify({ errors: a.errors, rawError: a.rawError }));

    // ---------- B) stereo evidence: 2-ch synthetic shared sound, path channel counts, capabilities, local SDP, limitation ----------
    const b = await callPageFn(page, async () => {
      const tone = await __qa.attachTone('qa-stereo', 'sound', { freq: 550, amp: 0.03, peer: { name: 'QA立体声', screen: true, sound: true, mic: false } });
      const start = performance.now();
      while (performance.now() - start < 7000 && !(audioDiagnostics().activeRoutes === 1 && audioDiagnostics().routes[0]?.anchorPaused === false && audioDiagnostics().routes[0]?.currentTime > 0.15)) await __qa.sleep(60);
      await __qa.sleep(300);
      const d = audioDiagnostics();
      const rv = d.routes.find(x => x.peerId === 'qa-stereo') || {};
      inspectSoundNegotiation();
      try { await refreshSharedAudioStats(); } catch {}
      await __qa.sleep(150);
      const d2 = audioDiagnostics();
      const r2 = d2.routes.find(x => x.peerId === 'qa-stereo') || {};
      const caps = (RTCRtpSender.getCapabilities?.('audio')?.codecs || []).map(c => ({ mimeType: c.mimeType, channels: c.channels ?? null, clockRate: c.clockRate ?? null, sdpFmtpLine: c.sdpFmtpLine || '' }));
      const sdp = up?.localDescription?.sdp || '';
      const parsed = parseOpusSdp(sdp);
      const params = senders.sound.getParameters();
      const s = d2.sharedAudio;
      return {
        tone, caps,
        route: { reason: r2.reason, channels: r2.channels, anchorMuted: r2.anchorMuted, anchorPaused: r2.anchorPaused, volume: r2.volume, targetGain: r2.targetGain, gainNodeValue: r2.gainNodeValue, sourceKind: r2.sourceKind },
        shared: {
          soundMaxBitrate: s.soundMaxBitrate, micMaxBitrate: s.micMaxBitrate, soundLimitCalls: s.soundLimitCalls,
          path: s.path,
          stereo: { attempt: s.stereo.attempt, local: s.stereo.local, remote: s.stereo.remote, localOffered: s.stereo.localOffered, remoteNegotiated: s.stereo.remoteNegotiated, localFmtp: s.stereo.localFmtp, remoteFmtp: s.stereo.remoteFmtp, capabilities: s.stereo.capabilities, trackChannels: s.stereo.trackChannels },
          limitation: s.limitation,
        },
        sdp: { audioLines: parsed.audioLines.filter(l => /rtpmap|fmtp|m=audio/.test(l)), channels: parsed.channels, stereo: parsed.stereo, fmtp: parsed.fmtp },
        senderParams: { encodings: params.encodings, topLevelKeys: Object.keys(params) },
        errors: __qa.snapshot().errors,
      };
    });
    r.evidence('stereo', {
      caps: b.caps, route: b.route, shared: b.shared, sdp: b.sdp, senderParams: b.senderParams,
    });
    const opus = b.caps.find(c => /^audio\/opus$/i.test(c.mimeType));
    r.ok('RTCRtpSender.getCapabilities("audio")：Opus 报告 channels=2（可取得的本端声道能力证据）', opus?.channels === 2, JSON.stringify(opus));
    r.ok('2 声道合成共享音轨：route trackSettingsChannelCount=2、sharedAudio.stereo.trackChannels=2',
      b.route.channels?.trackSettingsChannelCount === 2 && b.shared.stereo.trackChannels === 2,
      JSON.stringify({ track: b.route.channels?.trackSettingsChannelCount, shared: b.shared.stereo.trackChannels }));
    r.ok('远端 WebAudio 路径无单声道降混：source/gain/bus/limiter channelCount 均=2，source/gain channelCountMode=max',
      b.route.channels?.sourceChannelCount === 2 && b.route.channels?.gainChannelCount === 2 && b.route.channels?.busChannelCount === 2 && b.route.channels?.limiterChannelCount === 2 && b.route.channels?.sourceChannelCountMode === 'max' && b.route.channels?.gainChannelCountMode === 'max',
      JSON.stringify(b.route.channels));
    r.ok('sharedAudio.path 确认：sourceKind=MediaStreamAudioSourceNode、未引入 MediaStreamDestination/单声道节点、锚点 muted、元素 volume=1',
      b.shared.path?.sourceKind === 'MediaStreamAudioSourceNode' && b.shared.path?.mediaElementSourceUsed === false && b.shared.path?.monoNodesIntroduced === false && b.shared.path?.remoteUsesMediaStreamDestination === false && b.shared.path?.anchorMuted === true && b.shared.path?.elementVolume === 1,
      JSON.stringify(b.shared.path));
    r.ok('共享音轨发送端参数：maxBitrate=96000；sharedAudio 预算常量 96000/32000', b.senderParams.encodings?.[0]?.maxBitrate === 96000 && b.shared.soundMaxBitrate === 96000 && b.shared.micMaxBitrate === 32000, JSON.stringify({ sender: b.senderParams.encodings?.[0], shared: [b.shared.soundMaxBitrate, b.shared.micMaxBitrate] }));
    r.ok('本端 Opus SDP 证据可取得：offer 的 opus/48000/2 与 fmtp 已解析', b.sdp.channels === 2 && typeof b.sdp.fmtp === 'string' && b.sdp.audioLines.some(l => /rtpmap:\d+ opus\/48000\/2/.test(l)), JSON.stringify({ channels: b.sdp.channels, fmtp: b.sdp.fmtp, lines: b.sdp.audioLines }));
    r.ok('立体声协商证据：app 记录了本端能力/尝试与本端 SDP（attempt 与 local 均非空）', !!b.shared.stereo.attempt && !!b.shared.stereo.local, JSON.stringify({ attempt: b.shared.stereo.attempt, local: b.shared.stereo.local }));
    r.ok('无 SFU 远端应答：remoteNegotiated=false、remoteFmtp 为空（不宣称服务端已协商立体声）', b.shared.stereo.remoteNegotiated === false && b.shared.stereo.remoteFmtp === '' && b.shared.stereo.remote === null, JSON.stringify({ remote: b.shared.stereo.remote, negotiated: b.shared.stereo.remoteNegotiated }));
    r.ok('limitation 明确说明未协商 Opus stereo=1 与需服务端支持（不修改 SFU/SDP）', typeof b.shared.limitation === 'string' && b.shared.limitation.includes('stereo=1') && /服务端|SFU|协议/.test(b.shared.limitation) && /未协商|未包含/.test(b.shared.limitation), b.shared.limitation);
    r.ok('getParameters() 不暴露声道字段（仅 encodings 等）；立体声只能由能力/SDP/声道路径佐证，实际线上声道未验证', b.senderParams.topLevelKeys.length > 0 && !b.senderParams.topLevelKeys.includes('channels') && b.senderParams.encodings.every(e => !('channels' in e)), JSON.stringify(b.senderParams.topLevelKeys));
    r.equal('立体声证据采集无未捕获错误', (b.errors || []).length, 0);

    // ---------- C) real screen-start path with fake getDisplayMedia -> limit('screen'); limit('sound') ----------
    const c = await callPageFn(page, async () => {
      const before = {
        soundLimitCalls: audioDiagnostics().sharedAudio.soundLimitCalls,
        soundMaxBitrate: senders.sound.getParameters().encodings?.[0]?.maxBitrate ?? null,
        screenMaxBitrate: senders.screen.getParameters().encodings?.[0]?.maxBitrate ?? null,
      };
      const pick = sender => {
        const p = sender.getParameters(); const e = p.encodings?.[0] || {};
        return { maxBitrate: e.maxBitrate ?? null, maxFramerate: e.maxFramerate ?? null, scaleResolutionDownBy: e.scaleResolutionDownBy ?? null, degradationPreference: p.degradationPreference ?? null };
      };
      const canvas = document.createElement('canvas');
      canvas.width = 640; canvas.height = 360;
      canvas.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:640px;height:360px';
      document.body.append(canvas);
      const g2d = canvas.getContext('2d');
      let tick = 0;
      const draw = () => { tick++; g2d.fillStyle = `hsl(${(tick * 7) % 360} 70% 50%)`; g2d.fillRect(0, 0, 640, 360); };
      draw();
      const timer = setInterval(draw, 100);
      const vstream = canvas.captureStream(10);
      const videoTrack = vstream.getVideoTracks()[0];
      const tone = await __qa.makeTone({ freq: 600, amp: 0.05, tag: 'fake-share-audio' });
      const audioTrack = __qa.trackOf(tone.id);
      const fakeStream = new MediaStream([videoTrack, audioTrack]);
      const proto = MediaDevices.prototype;
      const origGDM = proto.getDisplayMedia;
      let capturePatched = false;
      try { proto.getDisplayMedia = async () => fakeStream; capturePatched = true; } catch {}
      if (!capturePatched) {
        try { Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: async () => fakeStream, configurable: true }); capturePatched = true; } catch {}
      }
      const clearToast = () => { const t = document.getElementById('toast'); t.hidden = true; t.textContent = ''; };
      clearToast();
      let clickError = null;
      try { document.getElementById('screen').click(); } catch (e) { clickError = String(e); }
      const start = performance.now();
      let ready = false;
      while (performance.now() - start < 9000) {
        const d = audioDiagnostics();
        if (tracks.screen && tracks.sound && d.sharedAudio.soundLimitCalls > before.soundLimitCalls) { ready = true; break; }
        await __qa.sleep(70);
      }
      await __qa.sleep(400);
      const d = audioDiagnostics();
      const after = {
        soundLimitCalls: d.sharedAudio.soundLimitCalls,
        sound: pick(senders.sound), screen: pick(senders.screen),
        tracks: { screen: !!tracks.screen, sound: !!tracks.sound, screenProfile: tracks.screen?.profile ?? null, screenWaiting: tracks.screen?.waiting ?? null },
        self: { screen: !!self?.screen, sound: !!self?.sound, audios: document.querySelectorAll('#audios audio').length },
        remoteRoutes: d.activeRoutes, routeKind: d.routes[0]?.kind ?? null,
        screenButton: document.getElementById('screen').textContent,
        toast: { text: document.getElementById('toast').textContent, visible: !document.getElementById('toast').hidden },
        ready,
      };
      // stop the fake share through the real button
      try { document.getElementById('screen').click(); } catch {}
      const stopStart = performance.now();
      while (performance.now() - stopStart < 7000 && (tracks.screen || tracks.sound)) await __qa.sleep(70);
      await __qa.sleep(250);
      const afterStop = { screen: !!tracks.screen, sound: !!tracks.sound, selfScreen: !!self?.screen, selfSound: !!self?.sound };
      if (capturePatched) { try { proto.getDisplayMedia = origGDM; } catch {} try { delete navigator.mediaDevices.getDisplayMedia; } catch {} }
      clearInterval(timer); canvas.remove();
      try { __qa.stopTone(tone.id); } catch {}
      return { before, after, afterStop, capturePatched, clickError, errors: __qa.snapshot().errors };
    });
    r.evidence('screenStart', c);
    r.ok('假屏幕共享启动成功：tracks.screen/tracks.sound 就绪、profile=fast', c.after.ready === true && c.after.tracks.screen === true && c.after.tracks.sound === true && c.after.tracks.screenProfile === 'fast', JSON.stringify(c.after.tracks));
    r.ok('共享启动后 app 调用 limit("sound")：soundLimitCalls 增加，senders.sound maxBitrate=96000', c.after.soundLimitCalls > c.before.soundLimitCalls && c.after.sound.maxBitrate === 96000, JSON.stringify({ before: c.before.soundLimitCalls, after: c.after.soundLimitCalls, bitrate: c.after.sound.maxBitrate }));
    r.ok('共享启动同时应用屏幕档位：senders.screen maxBitrate=2800000、maxFramerate=60（fast/720p60）', c.after.screen.maxBitrate === 2800000 && c.after.screen.maxFramerate === 60 && c.after.screen.degradationPreference === 'maintain-framerate', JSON.stringify(c.after.screen));
    r.ok('假共享不产生远端音轨路由/锚点（只追加本机共享发送路径）：远端路由仍=1（qa-stereo），#audios audio 仍=1', c.after.remoteRoutes === 1 && c.after.self.audios === 1, JSON.stringify({ remoteRoutes: c.after.remoteRoutes, self: c.after.self }));
    r.ok('停止共享后清理：tracks.screen/tracks.sound 均停止', c.afterStop.screen === false && c.afterStop.sound === false, JSON.stringify(c.afterStop));
    r.equal('共享启动/停止路径无未捕获错误', (c.errors || []).length, 0);
    r.note('共享启动用假 getDisplayMedia（canvas.captureStream 视频轨 + 合成音频轨）驱动真实 toggle("screen") 代码路径，非真实屏幕/系统声音采集。');
    r.note('远端 SFU 未参与：没有远端应答 SDP，因此 stereo.remoteNegotiated=false；实际线上声道/是否真正立体声未验证，未修改 SFU。');
    r.note('“真实 RTCRtpSender”验证的是 Chrome 发送端 getParameters/setParameters 的值；服务端是否执行该码率/声道不在本机验收范围。');
  },
};
