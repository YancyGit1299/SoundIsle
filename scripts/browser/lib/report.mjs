// Assertion recorder and Markdown report rendering for the browser acceptance run.

const fmt = value => {
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  if (typeof value === 'string') return value.length > 160 ? value.slice(0, 157) + '…' : value;
  try { return JSON.stringify(value); } catch { return String(value); }
};

export class Recorder {
  constructor(suite) {
    this.suite = suite;
    this.assertions = [];
    this.notes = [];
    // Callable: r.evidence('key', value) while runner/report read r.evidence.data.
    this.evidence = Object.assign(
      (key, value) => { this.evidence.data[key] = value; return value; },
      { data: {} },
    );
  }

  add(name, pass, { actual, expected, tolerance, min, max, detail } = {}) {
    const entry = { name, pass: !!pass };
    if (actual !== undefined) entry.actual = actual;
    if (expected !== undefined) entry.expected = expected;
    if (tolerance !== undefined) entry.tolerance = tolerance;
    if (min !== undefined) entry.min = min;
    if (max !== undefined) entry.max = max;
    if (detail !== undefined) entry.detail = detail;
    this.assertions.push(entry);
    if (pass) {
      console.log(`    ✓ ${name}${detail !== undefined && typeof detail === 'string' ? ' — ' + detail : ''}`);
    } else {
      const bits = [];
      if (actual !== undefined) bits.push(`actual=${fmt(actual)}`);
      if (expected !== undefined) bits.push(`expected=${fmt(expected)}`);
      if (min !== undefined || max !== undefined) bits.push(`range=[${min ?? '-∞'}, ${max ?? '+∞'}]`);
      if (detail !== undefined) bits.push(typeof detail === 'string' ? detail : JSON.stringify(detail));
      console.log(`    ✗ ${name} — ${bits.join('; ') || 'assertion failed'}`);
    }
    return !!pass;
  }

  ok(name, value, detail) { return this.add(name, !!value, { actual: value, detail }); }
  equal(name, actual, expected, detail) {
    const pass = Object.is(actual, expected) || (typeof actual === 'number' && typeof expected === 'number' && Math.abs(actual - expected) < 1e-9);
    return this.add(name, pass, { actual, expected, detail });
  }
  near(name, actual, expected, tolerance, detail) {
    return this.add(name, typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
      { actual, expected, tolerance, detail });
  }
  between(name, actual, min, max, detail) {
    return this.add(name, typeof actual === 'number' && Number.isFinite(actual) && actual >= min && actual <= max,
      { actual, min, max, detail });
  }
  above(name, actual, threshold, detail) {
    return this.add(name, typeof actual === 'number' && Number.isFinite(actual) && actual > threshold,
      { actual, min: threshold, detail: detail || `> ${threshold}` });
  }
  atLeast(name, actual, threshold, detail) {
    return this.add(name, typeof actual === 'number' && Number.isFinite(actual) && actual >= threshold,
      { actual, min: threshold, detail: detail || `>= ${threshold}` });
  }
  below(name, actual, threshold, detail) {
    return this.add(name, typeof actual === 'number' && Number.isFinite(actual) && actual < threshold,
      { actual, max: threshold, detail: detail || `< ${threshold}` });
  }
  include(name, haystack, needle, detail) {
    const pass = typeof haystack === 'string' && haystack.includes(needle);
    return this.add(name, pass, { actual: pass ? undefined : fmt(haystack), expected: needle, detail });
  }
  exclude(name, haystack, needle, detail) {
    const pass = typeof haystack !== 'string' || !haystack.includes(needle);
    return this.add(name, pass, { actual: pass ? undefined : fmt(haystack), expected: `without "${needle}"`, detail });
  }
  deepEqual(name, actual, expected, detail) {
    let a, b;
    try { a = JSON.stringify(actual); b = JSON.stringify(expected); } catch { a = String(actual); b = String(expected); }
    return this.add(name, a === b, { actual, expected, detail });
  }
  note(text) {
    this.notes.push(text);
    console.log(`    note: ${text}`);
  }
  get passed() { return this.assertions.filter(a => a.pass).length; }
  get failed() { return this.assertions.filter(a => !a.pass); }
}

const statusLabel = status => ({ pass: '✅ PASS', fail: '❌ FAIL', error: '💥 ERROR', empty: '⚠️ EMPTY', skipped: '⏭️ SKIP' }[status] || status);

function assertionRows(assertions) {
  if (!assertions.length) return ['（本组没有断言）', ''];
  const lines = ['| 断言 | 结果 | 实测 | 期望/范围 |', '|---|---|---|---|'];
  for (const a of assertions) {
    let expected = '';
    if (a.expected !== undefined) expected = `\`${fmt(a.expected)}\``;
    else if (a.min !== undefined || a.max !== undefined) expected = `[${a.min ?? '-∞'}, ${a.max ?? '+∞'}]`;
    else if (a.tolerance !== undefined) expected = `±${a.tolerance}`;
    const actual = a.actual === undefined ? '' : `\`${fmt(a.actual)}\``;
    lines.push(`| ${a.pass ? '✅' : '❌'} ${String(a.name).replace(/\|/g, '\\|')} | ${a.pass ? 'pass' : 'FAIL'} | ${actual} | ${expected}${a.detail && typeof a.detail === 'string' ? ' · ' + a.detail.replace(/\|/g, '\\|') : ''} |`);
  }
  lines.push('');
  return lines;
}

export function renderReport({ meta, suites, safety, findings }) {
  const lines = [];
  const env = meta.environment;
  const summary = meta.summary;
  lines.push('# SoundIsle 网页音频诊断 v17 · 真实无头 Chrome 验收报告', '');
  lines.push(`- 生成时间：${meta.generatedAtIso}`);
  lines.push(`- 结果文件：\`${meta.jsonPath}\`（同内容最新副本 \`${meta.latestJsonPath}\`）`);
  lines.push(`- 复跑命令：\`${meta.replayCommand}\``);
  lines.push(`- Git：分支 \`${meta.git.branch}\` @ \`${meta.git.head}\`${meta.git.dirty.length ? `；工作区改动：${meta.git.dirty.map(f => '`' + f + '`').join('、')}` : ''}`);
  lines.push(`- 环境：Node ${env.node}；Chrome ${env.chromeProduct}（${env.chromeRevision || 'rev n/a'}）；平台 ${env.platform}`);
  lines.push(`- Chrome 参数：\`${env.chromeArgs.join(' ')}\``);
  lines.push(`- 隔离 profile：\`${env.userDataDir}\`（临时目录，运行结束删除）`);
  lines.push(`- 本地静态服务：\`${env.serverOrigin}\`（仅 127.0.0.1；/ws 为本地信令桩，无 SFU、无生产请求）`);
  lines.push(`- 汇总：**${summary.suitesPassed}/${summary.suitesTotal} 组通过**，断言 ${summary.assertionsPassed}/${summary.assertionsTotal} 通过${summary.failedAssertions.length ? `；失败断言：${summary.failedAssertions.map(x => '`' + x + '`').join('、')}` : ''}`);
  lines.push('');
  lines.push('> 说明：本报告只把“真实 Chrome 中执行”的页面代码、真实 WebAudio/WebRTC/AudioWorklet 行为计为浏览器验收；合成音频、故障注入、合成成员/消息、以及在页面内驱动的内部函数均在对应位置明确标注。**没有**连接生产、SFU、真实蓝牙/USB 设备或真人 30 人。', '');

  lines.push('## 覆盖分类（先看这里）', '');
  lines.push('| 分类 | 本报告中的内容 |', '|---|---|');
  lines.push('| 真实 Chrome 中执行 | 真实 `site/app.js` / `site/gate.js` 在真实无头 Chrome 159 页面内运行：WebAudio 图、AnalyserNode 信号测量、`<audio srcObject>` 锚点、RTCPeerConnection 真实 sender/getParameters/setParameters、本地 P2P loopback 远端轨道、OfflineAudioContext AudioWorklet、真实 DOM/设置面板。 |');
  lines.push('| 合成音频 | WebAudio oscillator→MediaStreamAudioDestinationNode 合成音轨作为远端语音/共享声音；WAV blob 对照；本地 P2P loopback 的合成音源。 |');
  lines.push('| 故障注入 | 输出 `setSinkId` 拒绝、`play()` 抛 NotAllowedError、`devicechange`/`enumerateDevices` 设备消失、合成 track muted 事件、`getDisplayMedia` 假共享（若启用）、页面内部函数直接调用（`receive`/`attach`/`removePerson`/`limit` 等）与清除 15s 媒体 watchdog。均标注在对应断言/备注。 |');
  lines.push('| 未验证（不宣称） | 真实蓝牙/USB/耳机扬声器与真实设备切换、真人 30 人同时通话、真实 SFU 的应答 SDP/立体声协商/码率实际生效、真实系统共享声音采集、真实用户 Chrome 配置与非无头 GUI 窗口。 |');
  lines.push('');

  if (findings && findings.length) {
    lines.push('## 重要发现', '');
    for (const finding of findings) {
      lines.push(`### ${finding.title}`, '');
      for (const para of finding.paragraphs || []) lines.push(para, '');
      if (finding.table) {
        lines.push('| 测量 | 结果 |', '|---|---|');
        for (const row of finding.table) lines.push(`| ${row[0]} | ${row[1]} |`);
        lines.push('');
      }
      if (finding.bullets?.length) {
        for (const bullet of finding.bullets) lines.push(`- ${bullet}`);
        lines.push('');
      }
    }
  }

  if (safety) {
    lines.push('## 运行安全与隔离检查', '');
    lines.push(...assertionRows(safety.assertions));
  }

  lines.push('## 分组结果', '');
  lines.push('| 分组 | 说明 | 状态 | 断言 | 耗时 |', '|---|---|---|---|---|');
  for (const suite of suites) {
    lines.push(`| [${suite.id}](#${suite.id}) | ${suite.title} | ${statusLabel(suite.status)} | ${suite.assertions.filter(a => a.pass).length}/${suite.assertions.length} | ${(suite.durationMs / 1000).toFixed(1)}s |`);
  }
  lines.push('');

  for (const suite of suites) {
    lines.push(`## ${suite.id}`, '');
    lines.push(`**${suite.title}** · 状态：${statusLabel(suite.status)} · 耗时 ${(suite.durationMs / 1000).toFixed(1)}s`, '');
    lines.push(`- 分类标签：${suite.tags.join('；')}`);
    if (suite.error) lines.push(`- 错误：\`${String(suite.error).replace(/\n/g, ' ').slice(0, 500)}\``);
    for (const note of suite.notes || []) lines.push(`- 备注：${note}`);
    lines.push('');
    lines.push(...assertionRows(suite.assertions));
    if (suite.evidence && Object.keys(suite.evidence).length) {
      lines.push('<details><summary>证据数据（JSON 摘要，完整见结果 JSON）</summary>', '');
      lines.push('```json');
      lines.push(JSON.stringify(suite.evidence, null, 2));
      lines.push('```', '', '</details>', '');
    }
  }

  lines.push('## 未验证 / 不宣称', '');
  for (const line of [
    '真实蓝牙/USB/耳机等物理输出设备的热插拔、真实 `setSinkId` 硬件切换与真实设备消失：本报告只做了 API 级故障注入（拒绝/设备列表缺失）与本地 Chrome 的 Fake Audio Output 设备。',
    '真人 30 人同时通话、真实 SFU 媒体转发、真实网络抖动/丢包：本报告用 30 条合成音轨 + 本地页面内 `attach`/`removePerson` 验证客户端路由与资源释放；信令是本地桩，页面内两个 RTCPeerConnection 仅用于本地 loopback 证据。',
    '真实 SFU 远端应答 SDP、Opus stereo=1 协商与共享声音实际码率/声道：发送端 `RTCRtpSender.getParameters()/setParameters()` 的 maxBitrate 是真实 Chrome sender，但服务端未参与；立体声只验证本端能力/SDP 提议/信号路径不变，不宣称已通过 SFU 发送立体声。',
    '真实屏幕/系统声音采集（`getDisplayMedia` 实际选窗/系统音）：如使用共享启动路径，仅用假 `getDisplayMedia` 或直接调用 limit(sound) 验证客户端逻辑。',
    '真实用户 Chrome（可见窗口、用户扩展、真实声卡、真实已登录配置）：本报告始终使用 `--headless=new`、临时隔离 `--user-data-dir`、`--mute-audio` 与 Fake 设备；未连接任何已有 Chrome 调试端口。',
  ]) lines.push(`- ${line}`);
  lines.push('');
  lines.push('## 复跑', '');
  lines.push('```powershell');
  lines.push(meta.replayCommand);
  lines.push('# 只跑某组（示例）：');
  lines.push(`${meta.nodePath} scripts/browser/run-audio-acceptance.mjs --group=routing,diagnostics`);
  lines.push('# 查看分组：');
  lines.push(`${meta.nodePath} scripts/browser/run-audio-acceptance.mjs --list`);
  lines.push('```');
  lines.push('');
  lines.push('退出码：`0` 全部通过；`1` 断言失败或页面运行错误；`2` 基础设施错误（Chrome/CDP/静态服务/参数）。', '');
  return lines.join('\n');
}
