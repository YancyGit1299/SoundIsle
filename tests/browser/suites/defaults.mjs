// Input defaults: HTML + JS fallback = 100%, high-pass 65 Hz when noise suppression is on,
// saved values preserved, reset defaults, version/diagnostics UI presence.
import { readFileSync } from 'node:fs';
export default {
  id: 'defaults',
  title: '输入默认值 HTML/JS=100%、高通 65Hz（噪声开）、保存值保留、恢复默认、版本与诊断 UI 标记',
  tags: [
    '真实 Chrome 中执行（真实页面 DOM/localStorage/处理器/真实 fake 麦克风设备）',
    '合成/假设备（--use-fake-device-for-media-stream 的 fake 麦克风；本地输入链路，不是远端）',
    '无故障注入；含静态文件断言（HTML/JS 源码）',
  ],
  async run(ctx) {
    const { recorder: r, callPageFn } = ctx;
    const siteHtml = readFileSync(new URL('../../../site/index.html', import.meta.url), 'utf8');
    const appJs = readFileSync(new URL('../../../site/app.js', import.meta.url), 'utf8');
    const page = await ctx.openAppPage({ join: false });

    // ---- Static HTML/JS defaults (Node-side read; not browser execution) ----
    const volumeTag = (siteHtml.match(/<input[^>]*id="volume"[^>]*>/) || [''])[0];
    r.ok('HTML: #volume 默认 value="100" 且范围 0–400', /value="100"/.test(volumeTag) && /min="0"/.test(volumeTag) && /max="400"/.test(volumeTag), volumeTag);
    r.ok('HTML: #volValue 默认显示 100%', /id="volValue"[^>]*>\s*100%\s*</.test(siteHtml));
    r.ok('HTML: 诊断区域、复制/导出按钮与 beta 标记节点存在', /id="audioDiag"/.test(siteHtml) && /id="audioDiagText"/.test(siteHtml) && /id="audioDiagRefresh"/.test(siteHtml) && /id="audioDiagCopy"/.test(siteHtml) && /id="audioDiagExport"/.test(siteHtml) && /id="audioBeta"/.test(siteHtml));
    r.ok('JS: 回退常量 inputVolumeDefault=100 / 高通 on:65 off:20 / 码率 mic:32000 sound:96000', /AUDIO_INPUT_DEFAULT\s*=\s*100/.test(appJs) && /AUDIO_HIGHPASS\s*=\s*\{\s*on:\s*65\s*,\s*off:\s*20\s*\}/.test(appJs) && /AUDIO_BITRATES\s*=\s*\{\s*mic:\s*32000\s*,\s*sound:\s*96000\s*\}/.test(appJs));
    r.ok('JS: 恢复默认按钮重置为 100% 与 -48 dB', /\$\('volume'\)\.value=100;\$\('volume'\)\.oninput\(\)/.test(appJs) && /\$\('sensitivity'\)\.value=-48;\$\('sensitivity'\)\.oninput\(\)/.test(appJs));
    r.ok('JS: 远端音频不再调用 createMediaElementSource（源码仅注释提及）', !/createMediaElementSource\s*\(/.test(appJs.replace(/\/\/.*$/gm, '')));

    // ---- Fresh profile runtime state (HTML parsed + JS fallback, no saved localStorage) ----
    const fresh = await callPageFn(page, () => ({
      volume: document.getElementById('volume').value,
      volValue: document.getElementById('volValue').textContent,
      volMax: document.getElementById('volume').max,
      volMin: document.getElementById('volume').min,
      sensitivity: document.getElementById('sensitivity').value,
      gateValue: document.getElementById('gateValue').textContent,
      noise: document.getElementById('noise').checked,
      homeNoise: document.getElementById('homeNoise').checked,
      storage: { vol: localStorage.getItem('siVolumeV2'), gate: localStorage.getItem('siGate'), noise: localStorage.getItem('siNoise') },
      tuning: { volume: tuning.volume, threshold: tuning.threshold },
      diag: audioDiagnostics(),
      appScript: [...document.scripts].map(s => s.src).find(s => /app\.js/.test(s)) || '',
      perfScript: [...document.scripts].map(s => s.src).find(s => /performance\.js/.test(s)) || '',
      cssHref: [...document.querySelectorAll('link[rel=stylesheet]')].map(l => l.href).join(' '),
      title: document.title,
    }));
    r.evidence('freshState', fresh);
    r.equal('全新 profile 的输入音量 HTML/JS 默认=100', fresh.volume, '100');
    r.equal('全新 profile 的音量读数默认=100%', fresh.volValue, '100%');
    r.equal('输入音量范围 min/max=0/400', `${fresh.volMin}/${fresh.volMax}`, '0/400');
    r.equal('全新 profile 的 tuning.volume JS 回退=100', fresh.tuning.volume, 100);
    r.equal('说话阈值默认=-48 dB', fresh.sensitivity, '-48');
    r.equal('阈值读数默认=-48 dB', fresh.gateValue, '-48 dB');
    r.equal('tuning.threshold 默认=-48', fresh.tuning.threshold, -48);
    r.ok('智能降噪默认开启（#noise 与 #homeNoise）', fresh.noise === true && fresh.homeNoise === true);
    r.ok('全新 profile 无已保存输入设置（localStorage 为空）', fresh.storage.vol === null && fresh.storage.gate === null && fresh.storage.noise === null, JSON.stringify(fresh.storage));
    r.deepEqual('audioDiagnostics().config 报告默认 100% / 高通 65/20 / 码率 96000/32000', fresh.diag.config, {
      inputVolumeDefault: 100,
      inputHighpass: { noiseOn: 65, noiseOff: 20 },
      soundMaxBitrate: 96000,
      micMaxBitrate: 32000,
      outputLatencyHint: 'interactive',
    });
    r.equal('版本标签 web-v18-schema3', fresh.diag.version, 'web-v18-schema3');
    r.equal('beta 文案 网页音频诊断版 v18-schema3', fresh.diag.betaLabel, '网页音频诊断版 v18-schema3');
    r.equal('缓存/应用版本 20270101-schema3', fresh.diag.appVersion, '20270101-schema3');
    r.include('app.js 引用带缓存版本 20270101-schema3', fresh.appScript, '20270101-schema3');
    r.include('performance.js 引用带缓存版本 20270101-schema3', fresh.perfScript, '20270101-schema3');
    r.include('style.css 引用带缓存版本 20270101-schema3', fresh.cssHref, '20270101-schema3');
    r.equal('未入房时无远端路由，summary=idle', fresh.diag.summary.reason, 'idle');

    // ---- Settings panel: diagnostics UI + beta marker ----
    await callPageFn(page, () => { document.getElementById('settings').click(); return true; });
    // The diagnostics text is now rendered from the sanitized schema-3 bundle
    // asynchronously; wait for the first render instead of a fixed sleep.
    await callPageFn(page, async () => {
      for (let i = 0; i < 100; i++) {
        const text = document.getElementById('audioDiagText')?.textContent || '';
        const stamp = document.getElementById('audioDiagUpdated')?.textContent || '';
        if (text.includes('SoundIsle 远端音频诊断') && stamp.includes('已脱敏')) return true;
        await new Promise(r => setTimeout(r, 50));
      }
      return false;
    });
    const ui = await callPageFn(page, () => {
      const pre = document.getElementById('audioDiagText');
      const section = document.getElementById('audioDiag');
      return {
        modalOpen: document.getElementById('modal').open,
        sectionVisible: !!section && section.offsetParent !== null && !section.hidden,
        beta: document.getElementById('audioBeta')?.textContent || '',
        text: pre?.textContent || '',
        buttons: { refresh: !!document.getElementById('audioDiagRefresh'), copy: !!document.getElementById('audioDiagCopy'), export: !!document.getElementById('audioDiagExport') },
        heading: document.getElementById('heading')?.textContent || '',
      };
    });
    r.evidence('diagnosticsUi', { ...ui, textLength: ui.text.length, textHead: ui.text.split('\n').slice(0, 8) });
    r.ok('设置面板打开且诊断区域可见', ui.modalOpen && ui.sectionVisible && ui.heading === '音视频设置');
    r.include('标记文案：网页音频诊断版 v18-schema3 · web-v18-schema3', ui.beta, '网页音频诊断版 v18-schema3');
    r.include('标记含 web-v18-schema3', ui.beta, 'web-v18-schema3');
    r.include('诊断文本为可读文本（含标题/输出上下文/总体结论/共享声音/输入默认值）', ui.text, 'SoundIsle 远端音频诊断');
    r.include('诊断文本含总体结论（无路由 idle）', ui.text, '当前没有远端音频');
    r.include('诊断文本含输入默认值 100%', ui.text, '输入默认值: 100%');
    r.include('诊断文本含高通 65/20 说明', ui.text, '降噪开 65Hz / 关 20Hz');
    r.include('诊断文本含共享声音信息', ui.text, '共享声音');
    r.include('诊断文本含立体声协商/限制说明', ui.text, '立体声');
    r.ok('诊断刷新/复制/导出按钮存在', ui.buttons.refresh && ui.buttons.copy && ui.buttons.export);
    await ctx.delay(1100); // ensure the updated-at clock can change on refresh
    const refreshed = await callPageFn(page, async () => {
      const before = document.getElementById('audioDiagText').textContent.length;
      const beforeStamp = document.getElementById('audioDiagUpdated')?.textContent || '';
      document.getElementById('audioDiagRefresh').click();
      let after = 0, stamp = '';
      for (let i = 0; i < 100; i++) {
        await new Promise(r => setTimeout(r, 50));
        after = document.getElementById('audioDiagText').textContent.length;
        stamp = document.getElementById('audioDiagUpdated')?.textContent || '';
        if (after > 50 && stamp && stamp !== beforeStamp) break;
      }
      return { after, before, beforeStamp, stamp };
    });
    r.ok('诊断刷新按钮可重新渲染（文本仍非空）', refreshed.after > 50, JSON.stringify(refreshed));
    const copy = await callPageFn(page, async () => {
      const before = document.getElementById('audioDiagCopy').textContent;
      document.getElementById('audioDiagCopy').click();
      await new Promise(r => setTimeout(r, 250));
      const selection = String(window.getSelection?.() || '');
      return { before, after: document.getElementById('audioDiagCopy').textContent, selectionLength: selection.length, toast: document.getElementById('toast').textContent };
    });
    r.ok('诊断复制按钮：成功复制或回退为选中文本/明确提示', copy.after === '已复制' || copy.selectionLength > 100 || /已选中|复制失败|Ctrl\+C/.test(copy.toast), JSON.stringify(copy));
    await callPageFn(page, () => { document.getElementById('close').click(); return true; });
    await ctx.delay(100);

    // ---- Join + real fake microphone: high-pass 65 Hz with noise on, gate worklet, 20 Hz noise off ----
    await ctx.joinRoom(page);
    await callPageFn(page, () => { document.getElementById('mic').click(); return true; });
    await ctx.waitForPage(page, () => !!(tracks.mic && processors.get(tracks.mic) && processors.get(tracks.mic).filter), { timeoutMs: 12000, label: 'microphone processors ready' });
    await ctx.delay(200);
    const micOn = await callPageFn(page, () => {
      const track = tracks.mic;
      const p = processors.get(track);
      return {
        trackId: track.id,
        readyState: track.readyState,
        filterType: p.filter.type,
        highpassValue: p.filter.frequency.value,
        noiseChecked: document.getElementById('noise').checked,
        hasGateNode: !!p.gate,
        gateIsWorklet: typeof AudioWorkletNode !== 'undefined' && p.gate instanceof AudioWorkletNode,
        rawSettings: p.raw.getSettings ? p.raw.getSettings() : null,
        tuning: { volume: tuning.volume, threshold: tuning.threshold },
        diagConfig: audioDiagnostics().config,
        selfAudios: document.querySelectorAll('#audios audio').length,
      };
    });
    r.evidence('micNoiseOn', micOn);
    r.ok('真实 fake 麦克风已开麦并创建输入处理器', !!micOn.trackId && micOn.readyState === 'live');
    r.equal('高通滤波器类型 = highpass', micOn.filterType, 'highpass');
    r.near('降噪开启时高通频率 = 65 Hz（getTrack 初始值）', micOn.highpassValue, 65, 0.5);
    r.ok('输入链路使用真实 AudioWorkletNode（speech-gate）', micOn.hasGateNode && micOn.gateIsWorklet);
    r.ok('开麦后 tuning 仍为默认 100% / -48 dB', micOn.tuning.volume === 100 && micOn.tuning.threshold === -48);
    r.equal('开麦未创建任何远端 <audio> 锚点（自音频不走远端路由）', micOn.selfAudios, 0);

    const noiseOff = await callPageFn(page, async () => {
      const box = document.getElementById('noise');
      box.checked = false; box.dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 450));
      const p = processors.get(tracks.mic);
      return { value: p.filter.frequency.value, checked: box.checked, home: document.getElementById('homeNoise').checked, saved: localStorage.getItem('siNoise') };
    });
    r.near('关闭智能降噪后高通降到 20 Hz', noiseOff.value, 20, 0.6, JSON.stringify({ checked: noiseOff.checked, home: noiseOff.home, saved: noiseOff.saved }));
    r.ok('降噪复选框/主页同步为关闭并持久化 siNoise=0', noiseOff.checked === false && noiseOff.home === false && noiseOff.saved === '0');
    const noiseOn = await callPageFn(page, async () => {
      const box = document.getElementById('noise');
      box.checked = true; box.dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 450));
      const p = processors.get(tracks.mic);
      return { value: p.filter.frequency.value, checked: box.checked, home: document.getElementById('homeNoise').checked, saved: localStorage.getItem('siNoise') };
    });
    r.near('重新开启智能降噪后高通回到 65 Hz', noiseOn.value, 65, 0.6, JSON.stringify({ checked: noiseOn.checked, home: noiseOn.home, saved: noiseOn.saved }));
    await callPageFn(page, () => { document.getElementById('mic').click(); return true; });
    await ctx.waitForPage(page, () => !tracks.mic, { timeoutMs: 8000, label: 'microphone stopped' });

    // ---- Saved values preserved (150% / -40 dB / noise off), reload page; then 恢复默认 ----
    await callPageFn(page, () => { localStorage.setItem('siVolumeV2', '150'); localStorage.setItem('siGate', '-40'); localStorage.setItem('siNoise', '0'); return true; });
    const loaded = page.waitForEvent('Page.loadEventFired', { timeoutMs: 15000, label: 'reload after saved values' });
    await page.send('Page.reload');
    await loaded;
    await ctx.waitAppLoaded(page, { timeoutMs: 25000, join: false, audit: true });
    const saved = await callPageFn(page, () => ({
      volume: document.getElementById('volume').value,
      volValue: document.getElementById('volValue').textContent,
      sensitivity: document.getElementById('sensitivity').value,
      gateValue: document.getElementById('gateValue').textContent,
      noise: document.getElementById('noise').checked,
      homeNoise: document.getElementById('homeNoise').checked,
      tuning: { volume: tuning.volume, threshold: tuning.threshold },
      storage: { vol: localStorage.getItem('siVolumeV2'), gate: localStorage.getItem('siGate'), noise: localStorage.getItem('siNoise') },
    }));
    r.evidence('savedState', saved);
    r.ok('已保存音量 150% 被保留（HTML/JS 默认不覆盖）', saved.volume === '150' && saved.volValue === '150%' && saved.tuning.volume === 150, JSON.stringify(saved));
    r.ok('已保存阈值 -40 dB 被保留', saved.sensitivity === '-40' && saved.gateValue === '-40 dB' && saved.tuning.threshold === -40);
    r.ok('已保存降噪关闭被保留', saved.noise === false && saved.homeNoise === false);
    await callPageFn(page, () => { document.getElementById('settings').click(); return true; });
    await ctx.delay(200);
    const reset = await callPageFn(page, () => {
      document.getElementById('defaults').click();
      return {
        volume: document.getElementById('volume').value,
        volValue: document.getElementById('volValue').textContent,
        sensitivity: document.getElementById('sensitivity').value,
        gateValue: document.getElementById('gateValue').textContent,
        tuning: { volume: tuning.volume, threshold: tuning.threshold },
        storage: { vol: localStorage.getItem('siVolumeV2'), gate: localStorage.getItem('siGate') },
        diag: audioDiagnostics().config,
      };
    });
    r.ok('“恢复默认”把音量/阈值重置为 100% / -48 dB（含 localStorage 与 tuning）', reset.volume === '100' && reset.volValue === '100%' && reset.sensitivity === '-48' && reset.gateValue === '-48 dB' && reset.tuning.volume === 100 && reset.tuning.threshold === -48 && reset.storage.vol === '100' && reset.storage.gate === '-48', JSON.stringify(reset));
    r.equal('JS config 常量不随保存值变化（inputVolumeDefault 始终 100）', reset.diag.inputVolumeDefault, 100);
    await callPageFn(page, () => { document.getElementById('close').click(); return true; });

    // Saved noise-off path: reload again, join, open mic -> high-pass should start at 20 Hz.
    await callPageFn(page, () => { localStorage.setItem('siNoise', '0'); return true; });
    const loaded2 = page.waitForEvent('Page.loadEventFired', { timeoutMs: 15000, label: 'reload for noise off' });
    await page.send('Page.reload');
    await loaded2;
    await ctx.waitAppLoaded(page, { timeoutMs: 25000, join: false, audit: true });
    await ctx.joinRoom(page);
    await callPageFn(page, () => { document.getElementById('mic').click(); return true; });
    await ctx.waitForPage(page, () => !!(tracks.mic && processors.get(tracks.mic) && processors.get(tracks.mic).filter), { timeoutMs: 12000, label: 'microphone ready (noise off)' });
    const noiseOffStart = await callPageFn(page, () => ({
      frequency: processors.get(tracks.mic).filter.frequency.value,
      filterType: processors.get(tracks.mic).filter.type,
      noise: document.getElementById('noise').checked,
      rawNoiseSuppression: processors.get(tracks.mic).raw.getSettings?.().noiseSuppression ?? null,
    }));
    r.near('已保存降噪关闭时重新开麦，高通初始即为 20 Hz', noiseOffStart.frequency, 20, 0.5, JSON.stringify(noiseOffStart));
    r.equal('降噪关闭状态 checkbox=false', noiseOffStart.noise, false);
    await callPageFn(page, () => { document.getElementById('mic').click(); return true; });
    await ctx.waitForPage(page, () => !tracks.mic, { timeoutMs: 8000, label: 'microphone stopped (final)' });

    const finalFacts = await ctx.getFacts(page);
    r.equal('开麦/关麦不产生远端路由（activeRoutes=0）', finalFacts.diag.activeRoutes, 0);
    r.equal('开麦/关麦不创建远端音频锚点（#audios audio=0）', finalFacts.diag.activeElements, 0);
    r.equal('输出上下文仍为 none/未创建（无远端音频）', finalFacts.diag.output.state, 'none');
    r.ok('页面运行期间无未捕获错误', !(finalFacts.audit?.errors || []).length, JSON.stringify(finalFacts.audit?.errors || []));
  },
};
