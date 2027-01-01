// Test-only local UDP relay with fixed-seed RTP impairment (delay/jitter/
// reorder/loss) for the five-client local-SFU harness (Phase 3, WEB-E2E-08..10).
//
// Topology (loopback only, no production SFU/Nginx/firewall/UDP buffer changes):
//   browser PC  <-->  relay socket 127.0.0.1:ephemeral  <-->  local SFU UDP mux
//
// For every browser client x PeerConnection (`up`/`down`) the signaling proxy
// rewrites SDP + ICE candidates on BOTH sides to one relay socket. The relay is
// a "hairpin": the browser sends to the relay port and the SFU sends to the same
// relay port; each side's original endpoint is learned from the datagrams (and
// from the pre-rewrite candidate as a diagnostic hint). Forwarding uses the
// relay socket itself, so both peers see the relay endpoint they were promised
// and ICE/DTLS/STUN remain valid end-to-end. ICE credentials, DTLS
// fingerprints and m-lines are never touched by this module.
//
// Impairment policy (approved plan §4.5):
//   - only RTP/SRTP packets are impaired; STUN, DTLS and RTCP are forwarded
//     immediately (so ICE/DTLS never break and NACK/RTCP remain truthful);
//   - profile `delay-jitter-reorder`: base one-way delay + per-packet jitter +
//     a few adjacent reorders; profile `loss`: fixed-seed random RTP drops;
//     profile `combined`: both;
//   - fixed seed; each rule gets a deterministic PRNG stream derived from
//     hash(baseSeed, linkId, direction);
//   - bounded memory: per-direction delay queues are capped; an overflowing
//     queue drops the incoming packet and counts it (never grows unbounded);
//   - all sockets/timers are closed by close(); verifyPortsFree() re-binds each
//     relay port exclusively to prove it was released.
//
// Counters are real relay faucet counts (received/forwarded/dropped/delayed/
// reordered/bypassed) and are never derived from getStats. Results store only
// ports/booleans/counts (no IP literals, no candidate strings, no credentials).
import { createSocket } from 'node:dgram';
import { createHash } from 'node:crypto';

export const RELAY_ADVERTISE_HOST = '127.0.0.1';
export const DEFAULT_RELAY_SEED = 20270101;
export const DEFAULT_MAX_DELAY_QUEUE = 512;
export const DEFAULT_MAX_PENDING_DOWNLINK = 64;

export const IMPAIRMENT_PROFILES = Object.freeze({
  'delay-jitter-reorder': Object.freeze({ baseDelayMs: 100, jitterMaxMs: 60, reorderPct: 1.5, reorderHoldMs: 40, lossPct: 0 }),
  loss: Object.freeze({ baseDelayMs: 0, jitterMaxMs: 0, reorderPct: 0, reorderHoldMs: 0, lossPct: 2.5 }),
  combined: Object.freeze({ baseDelayMs: 100, jitterMaxMs: 60, reorderPct: 1.5, reorderHoldMs: 40, lossPct: 2 }),
});

// Accept the aliases used in the plan / messages and normalise to one profile id.
export function normalizeProfileName(input) {
  const s = String(input ?? '').trim().toLowerCase().replace(/[\s_+]+/g, '-');
  if (['delay-jitter-reorder', 'delay-jitter', 'jitter', 'delay', 'djr'].includes(s)) return 'delay-jitter-reorder';
  if (['loss', 'packet-loss', 'drop', 'random-loss'].includes(s)) return 'loss';
  if (['combined', 'combo', 'mixed'].includes(s)) return 'combined';
  throw new Error(`unknown impairment profile: ${JSON.stringify(input)} (supported: delay-jitter-reorder, loss, combined)`);
}

const PARAM_LIMITS = Object.freeze({
  baseDelayMs: [0, 300], jitterMaxMs: [0, 150], reorderPct: [0, 100], reorderHoldMs: [0, 200], lossPct: [0, 100],
});

export function resolveImpairmentParams(input = {}) {
  const profile = normalizeProfileName(input.profile ?? 'delay-jitter-reorder');
  const params = { ...IMPAIRMENT_PROFILES[profile] };
  for (const [key, [min, max]] of Object.entries(PARAM_LIMITS)) {
    if (input[key] === undefined || input[key] === null) continue;
    const n = Number(input[key]);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`invalid impairment parameter ${key}=${JSON.stringify(input[key])} (expected ${min}..${max})`);
    params[key] = n;
  }
  return { profile, params };
}

export function hashSeed(...parts) {
  const h = createHash('sha256').update(parts.map(p => String(p)).join('|')).digest();
  const v = h.readUInt32LE(0);
  return v === 0 ? 1 : v;
}

// Deterministic xorshift32 (same family as fake-audio.mjs) in [0,1).
export class XorShift32 {
  constructor(seed = 1) { this.state = (Number(seed) >>> 0) || 1; }
  next() {
    let s = this.state;
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    this.state = s;
    return s / 0xffffffff;
  }
}

// Classify a UDP datagram without decrypting it. Only `rtp` is eligible for
// impairment; STUN/DTLS/RTCP (and anything unrecognised) pass through untouched.
export function classifyDatagram(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 1) return 'other';
  const b0 = buf[0], b1 = buf.length > 1 ? buf[1] : 0;
  // STUN: top two bits 00 + magic cookie at offset 4 (RFC 5389).
  if (buf.length >= 20 && (b0 & 0xc0) === 0 && buf.readUInt32BE(4) === 0x2112a442) return 'stun';
  // DTLS record: content type 20..23, version 0xFE 0xFD/0xFF (DTLS 1.x).
  if (buf.length >= 5 && b0 >= 20 && b0 <= 23 && b1 === 0xfe) return 'dtls';
  // RTP/RTCP version bits are 10. RTCP packet types 192..223; RTP payload type 0..127.
  if ((b0 & 0xc0) === 0x80) {
    if (b1 >= 192 && b1 <= 223) return 'rtcp';
    if (b1 <= 127) return 'rtp';
  }
  return 'other';
}

export function rtpSsrc(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 12 ? buf.readUInt32BE(8) : 0;
}

// Bounded delay queue ordered by release time. Actual reordering is measured
// per RTP SSRC in release order (a packet released after a higher sequence
// number of the same SSRC is counted as reordered).
export class DelayQueue {
  constructor({ maxEntries = DEFAULT_MAX_DELAY_QUEUE } = {}) {
    this.maxEntries = maxEntries;
    this.entries = [];
    this.maxReleasedSeqBySsrc = new Map();
    this.released = 0;
    this.dropOverflow = 0;
  }
  get size() { return this.entries.length; }
  push(entry) {
    if (this.entries.length >= this.maxEntries) { this.dropOverflow++; return false; }
    // Insert keeping (releaseAt, seq) order; queues are tiny (tens of packets).
    let i = this.entries.length;
    while (i > 0) {
      const p = this.entries[i - 1];
      if (p.releaseAt < entry.releaseAt || (p.releaseAt === entry.releaseAt && p.seq <= entry.seq)) break;
      i--;
    }
    this.entries.splice(i, 0, entry);
    return true;
  }
  nextReleaseAt() { return this.entries.length ? this.entries[0].releaseAt : Infinity; }
  _release(entry) {
    const prev = this.maxReleasedSeqBySsrc.get(entry.ssrc);
    const reordered = prev !== undefined && entry.seq < prev;
    this.maxReleasedSeqBySsrc.set(entry.ssrc, prev === undefined ? entry.seq : Math.max(prev, entry.seq));
    this.released++;
    return reordered;
  }
  drainReady(now) {
    const out = [];
    while (this.entries.length && this.entries[0].releaseAt <= now) {
      const entry = this.entries.shift();
      out.push({ entry, reordered: this._release(entry) });
    }
    return out;
  }
  flushAll() {
    const out = [];
    while (this.entries.length) {
      const entry = this.entries.shift();
      out.push({ entry, reordered: this._release(entry) });
    }
    return out;
  }
  clear() { this.entries.length = 0; }
}

// Per-rule fixed-seed decision maker. It consumes one RNG draw per RTP packet
// for loss and one for jitter/reorder (only when the packet is not dropped), so
// a fixed packet sequence reproduces the same drop/delay pattern.
export class ImpairmentDecider {
  constructor({ params, seed }) {
    this.params = params;
    this.rng = new XorShift32(seed);
    this.considered = 0;
  }
  decide() {
    const p = this.params;
    this.considered++;
    if (p.lossPct > 0 && this.rng.next() * 100 < p.lossPct) return { drop: true, extraDelayMs: 0, reorder: false };
    let extraDelayMs = 0;
    let reorder = false;
    if (p.baseDelayMs > 0 || p.jitterMaxMs > 0 || p.reorderPct > 0) {
      if (p.jitterMaxMs > 0) extraDelayMs += Math.round(this.rng.next() * p.jitterMaxMs);
      if (p.reorderPct > 0 && this.rng.next() * 100 < p.reorderPct) {
        reorder = true;
        extraDelayMs += p.reorderHoldMs;
      }
    }
    return { drop: false, extraDelayMs, reorder };
  }
}

export function directionDelayApplied(params) {
  return !!(params && (params.baseDelayMs > 0 || params.jitterMaxMs > 0 || params.reorderPct > 0));
}

const COUNT_KEYS = [
  'received', 'rtpReceived', 'forwarded', 'dropped', 'delayed', 'reordered', 'delaySelected',
  'bypassStun', 'bypassDtls', 'bypassRtcp', 'bypassOther',
  'queueOverflowDropped', 'noRouteDropped', 'bytesReceived', 'bytesForwarded', 'bytesDropped',
];
const BYPASS_KEYS = ['bypassStun', 'bypassDtls', 'bypassRtcp', 'bypassOther'];

function emptyDirectionCounters() {
  const o = {};
  for (const k of COUNT_KEYS) o[k] = 0;
  o.lastForwardAt = null;
  o.maxQueueDepth = 0;
  return o;
}

function emptyCounters() {
  return { uplink: emptyDirectionCounters(), downlink: emptyDirectionCounters() };
}

// Scrub IPv4/IPv6 literals from error text before it can reach a result file.
export function scrubAddressLiterals(text) {
  return String(text ?? '')
    .replace(/(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g, '<redacted-ip>')
    .replace(/(?:\[[0-9A-Fa-f:]{2,}\]|(?:[0-9A-Fa-f]{1,4}:){2,7}[0-9A-Fa-f]{0,4})/g, '<redacted-ip>');
}

function normalizeClientRef(ref) {
  if (ref == null) return null;
  if (typeof ref === 'object') return ref.clientId ?? ref.id ?? ref.name ?? null;
  return String(ref);
}

function sideForTarget(target) {
  const side = target.side ? String(target.side).toLowerCase() : null;
  const direction = target.direction ? String(target.direction).toLowerCase().replace(/^up$/, 'uplink').replace(/^down$/, 'downlink') : null;
  if (side === 'up' || side === 'down') {
    return [{ side, direction: direction || (side === 'up' ? 'uplink' : 'downlink') }];
  }
  if (direction === 'uplink') return [{ side: 'up', direction: 'uplink' }];
  if (direction === 'downlink') return [{ side: 'down', direction: 'downlink' }];
  if (direction === 'both') return [{ side: 'up', direction: 'uplink' }, { side: 'down', direction: 'downlink' }];
  throw new Error(`invalid impairment target: ${JSON.stringify(target)} (need side up|down or direction uplink|downlink|both)`);
}

// One relay socket for one browser client x PeerConnection (side up/down).
export class RelayLink {
  constructor({ clientId, clientName, side, sfuHost, sfuPort, seed, maxQueue = DEFAULT_MAX_DELAY_QUEUE, maxPendingDownlink = DEFAULT_MAX_PENDING_DOWNLINK, onError = null, closingRef = null }) {
    this.id = `${clientId}:${side}`;
    this.clientId = clientId;
    this.clientName = clientName;
    this.side = side;
    this.sfuHost = sfuHost;
    this.sfuPort = sfuPort;
    this.baseSeed = seed;
    this.maxQueue = maxQueue;
    this.maxPendingDownlink = maxPendingDownlink;
    this.onError = onError;
    this.closingRef = closingRef || { value: false };
    this.socket = null;
    this.port = null;
    this.browserAddr = null;
    this.browserEndpoint = null; // {port, loopback, learnedAt}
    this.browserHint = null; // {port, loopback} diagnostic only, never used to forward
    this.sfuAddr = { address: sfuHost, port: sfuPort };
    this.counters = emptyCounters();
    this.queues = { uplink: new DelayQueue({ maxEntries: maxQueue }), downlink: new DelayQueue({ maxEntries: maxQueue }) };
    this.rules = {}; // direction -> { profile, params, seed, decider, active }
    this.pendingDown = [];
    this.seq = 0;
    this.timer = null;
    this.errors = [];
    this.teardownErrors = [];
    this.teardownPacketsDropped = 0;
    this.learnedAt = null;
    this.hintSeenAt = null;
  }

  async bind() {
    await new Promise((resolve, reject) => {
      const s = createSocket({ type: 'udp4', reuseAddr: false });
      this.socket = s;
      const onBindError = e => { try { s.close(); } catch {} reject(e); };
      s.once('error', onBindError);
      s.bind({ port: 0, address: RELAY_ADVERTISE_HOST, exclusive: true }, () => {
        s.removeListener('error', onBindError);
        s.on('error', e => this._recordError(e, 'socket'));
        s.on('message', (msg, rinfo) => this._onMessage(msg, rinfo));
        try { s.setRecvBufferSize?.(1 << 20); } catch {}
        try { s.setSendBufferSize?.(1 << 20); } catch {}
        this.port = s.address().port;
        resolve();
      });
    });
    return this;
  }

  _recordError(e, where) {
    const entry = { linkId: this.id, where, code: e?.code || 'ERR', message: scrubAddressLiterals(e?.message || e) };
    if (this.closingRef.value) {
      if (this.teardownErrors.length < 10) this.teardownErrors.push(entry);
      return;
    }
    if (this.errors.length < 20) this.errors.push(entry);
    if (this.onError) this.onError(entry);
  }

  setBrowserHint(candidateOriginal) {
    if (!candidateOriginal || !Number.isInteger(candidateOriginal.port) || candidateOriginal.port <= 0) return;
    const addr = String(candidateOriginal.address || '');
    if (!addr || addr === '0.0.0.0' || addr.endsWith('.local')) return;
    this.browserHint = { port: candidateOriginal.port, loopback: addr === '127.0.0.1' || addr === '::1' };
    this.hintSeenAt = Date.now();
  }

  setRule(direction, config, seed) {
    if (!['uplink', 'downlink'].includes(direction)) throw new Error(`invalid direction ${direction}`);
    const { profile, params } = config;
    this.rules[direction] = { profile, params: { ...params }, seed: hashSeed(seed, this.id, direction), decider: new ImpairmentDecider({ params, seed: hashSeed(seed, this.id, direction) }), active: true };
    return this.rules[direction].seed;
  }

  clearRules({ flush = true } = {}) {
    this.rules = {};
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!flush) { this.queues.uplink.clear(); this.queues.downlink.clear(); return; }
    for (const dir of ['uplink', 'downlink']) {
      const ready = this.queues[dir].flushAll();
      const c = this.counters[dir];
      for (const { entry, reordered } of ready) {
        if (reordered) c.reordered++;
        this._send(entry.payload, dir, c);
      }
    }
  }

  _onMessage(msg, rinfo) {
    const now = Date.now();
    const fromSfu = rinfo.port === this.sfuPort && rinfo.address === this.sfuHost;
    const dir = fromSfu ? 'downlink' : 'uplink';
    const c = this.counters[dir];
    c.received++;
    c.bytesReceived += msg.length;
    if (!fromSfu) {
      const changed = !this.browserAddr || this.browserAddr.port !== rinfo.port || this.browserAddr.address !== rinfo.address;
      this.browserAddr = { address: rinfo.address, port: rinfo.port };
      if (changed) {
        this.browserEndpoint = { port: rinfo.port, loopback: rinfo.address === '127.0.0.1' || rinfo.address === '::1', learnedAt: now };
        this.learnedAt = now;
        this._flushPendingDown();
      }
    }
    const kind = classifyDatagram(msg);
    if (kind !== 'rtp') {
      const key = kind === 'stun' ? 'bypassStun' : kind === 'dtls' ? 'bypassDtls' : kind === 'rtcp' ? 'bypassRtcp' : 'bypassOther';
      c[key]++;
      this._send(msg, dir, c);
      return;
    }
    c.rtpReceived++;
    const rule = this.rules[dir];
    if (!rule || !rule.active) { this._send(msg, dir, c); return; }
    const decision = rule.decider.decide();
    if (decision.drop) {
      c.dropped++;
      c.bytesDropped += msg.length;
      return;
    }
    if (!directionDelayApplied(rule.params)) { this._send(msg, dir, c); return; }
    c.delayed++;
    if (decision.reorder) c.delaySelected++;
    const releaseAt = now + rule.params.baseDelayMs + decision.extraDelayMs;
    const entry = { seq: this.seq++, arrivalAt: now, releaseAt, ssrc: rtpSsrc(msg), payload: msg, dir };
    const q = this.queues[dir];
    const accepted = q.push(entry);
    if (!accepted || q.size > c.maxQueueDepth) c.maxQueueDepth = q.size;
    if (!accepted) {
      c.queueOverflowDropped++;
      c.dropped++;
      c.bytesDropped += msg.length;
      return;
    }
    this._schedule();
  }

  _send(payload, dir, c) {
    const target = dir === 'downlink' ? this.browserAddr : this.sfuAddr;
    if (!target) {
      if (dir === 'downlink' && this.pendingDown.length < this.maxPendingDownlink) {
        this.pendingDown.push(payload);
        return;
      }
      c.noRouteDropped++;
      c.dropped++;
      c.bytesDropped += payload.length;
      return;
    }
    this.socket.send(payload, target.port, target.address, err => {
      if (err) this._recordError(err, `send-${dir}`);
    });
    c.forwarded++;
    c.bytesForwarded += payload.length;
    c.lastForwardAt = Date.now();
  }

  _flushPendingDown() {
    if (!this.browserAddr || !this.pendingDown.length) return;
    const c = this.counters.downlink;
    const pending = this.pendingDown.splice(0);
    for (const payload of pending) this._send(payload, 'downlink', c);
  }

  _schedule() {
    if (this.closingRef.value) return;
    const next = Math.min(this.queues.uplink.nextReleaseAt(), this.queues.downlink.nextReleaseAt());
    if (!Number.isFinite(next)) {
      if (this.timer) { clearTimeout(this.timer); this.timer = null; }
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    const delay = Math.max(0, next - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.closingRef.value) return;
      const now = Date.now();
      for (const dir of ['uplink', 'downlink']) {
        const ready = this.queues[dir].drainReady(now);
        const c = this.counters[dir];
        for (const { entry, reordered } of ready) {
          if (reordered) c.reordered++;
          this._send(entry.payload, dir, c);
        }
      }
      this._schedule();
    }, delay);
    if (this.timer.unref) this.timer.unref();
  }

  pendingCount() {
    return { uplink: this.queues.uplink.size, downlink: this.queues.downlink.size, pendingDown: this.pendingDown.length, timer: !!this.timer };
  }

  snapshot() {
    const counters = {};
    for (const dir of ['uplink', 'downlink']) counters[dir] = { ...this.counters[dir] };
    return {
      id: this.id, clientId: this.clientId, clientName: this.clientName, side: this.side,
      port: this.port, sfuEndpointPort: this.sfuPort,
      browserEndpoint: this.browserEndpoint ? { port: this.browserEndpoint.port, loopback: this.browserEndpoint.loopback, learned: true } : { port: null, loopback: null, learned: false },
      browserHint: this.browserHint ? { port: this.browserHint.port, loopback: this.browserHint.loopback } : null,
      activeRules: Object.entries(this.rules).map(([direction, r]) => ({ direction, profile: r.profile, params: { ...r.params }, ruleSeed: r.seed })),
      queued: this.pendingCount(),
      errors: this.errors.length,
      teardownErrors: this.teardownErrors.length,
      counters,
    };
  }

  async close() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const dropped = this.queues.uplink.size + this.queues.downlink.size + this.pendingDown.length;
    this.teardownPacketsDropped += dropped;
    this.queues.uplink.clear(); this.queues.downlink.clear(); this.pendingDown.length = 0;
    this.rules = {};
    this.counters = emptyCounters(); // free any payload references
    if (!this.socket) return { linkId: this.id, closed: true, port: this.port, dropped };
    const socket = this.socket;
    this.socket = null;
    await new Promise(resolve => { try { socket.close(() => resolve()); } catch { resolve(); } });
    return { linkId: this.id, closed: true, port: this.port, dropped };
  }
}

function normalizeCountersShape(links) {
  const aggregate = emptyCounters();
  for (const link of Object.values(links)) {
    for (const dir of ['uplink', 'downlink']) {
      for (const k of COUNT_KEYS) aggregate[dir][k] += link.counters?.[dir]?.[k] || 0;
      const last = link.counters?.[dir]?.lastForwardAt;
      if (last && (!aggregate[dir].lastForwardAt || last > aggregate[dir].lastForwardAt)) aggregate[dir].lastForwardAt = last;
    }
  }
  return aggregate;
}

export function diffSnapshotCounters(before, after) {
  // Accepts the `counters` block from snapshot() ({aggregate, links, ...}) and
  // returns numeric per-link/direction deltas for phase attribution.
  const out = { aggregate: { uplink: {}, downlink: {} }, links: {} };
  for (const dir of ['uplink', 'downlink']) {
    for (const k of COUNT_KEYS) out.aggregate[dir][k] = (after?.aggregate?.[dir]?.[k] || 0) - (before?.aggregate?.[dir]?.[k] || 0);
  }
  const ids = new Set([...Object.keys(before?.links || {}), ...Object.keys(after?.links || {})]);
  for (const id of ids) {
    const b = before?.links?.[id]?.counters || {};
    const a = after?.links?.[id]?.counters || {};
    out.links[id] = {};
    for (const dir of ['uplink', 'downlink']) {
      out.links[id][dir] = {};
      for (const k of COUNT_KEYS) out.links[id][dir][k] = (a?.[dir]?.[k] || 0) - (b?.[dir]?.[k] || 0);
    }
  }
  return out;
}

export function directionDelta(delta, linkId, direction) {
  return delta?.links?.[linkId]?.[direction] || null;
}

export function sumKeys(counters, keys = ['dropped', 'delayed', 'reordered']) {
  const out = {};
  for (const k of keys) out[k] = keys.reduce((n, kk) => n + (counters?.[kk] || 0), 0);
  return out;
}

export class RelayPool {
  constructor({ clients = [], sfuHost = RELAY_ADVERTISE_HOST, sfuPort, seed = DEFAULT_RELAY_SEED, maxQueue, maxPendingDownlink, onError = null } = {}) {
    if (!Number.isInteger(sfuPort) || sfuPort <= 0) throw new Error('RelayPool requires sfuPort');
    this.clients = clients.map(c => (typeof c === 'string' ? { id: c, name: c } : { id: c.id, name: c.name || c.id }));
    this.sfuHost = sfuHost;
    this.sfuPort = sfuPort;
    this.seed = seed;
    this.maxQueue = maxQueue ?? DEFAULT_MAX_DELAY_QUEUE;
    this.maxPendingDownlink = maxPendingDownlink ?? DEFAULT_MAX_PENDING_DOWNLINK;
    this.onError = onError;
    this.links = new Map();
    this.started = false;
    this.closed = false;
    this.closingRef = { value: false };
    this.errors = [];
    this.impairment = { profile: 'none', params: null, seed, targets: [], targetLinks: [], active: false, appliedAt: null, clearedAt: null };
    this.statsProvider = null;
    this.startedAt = null;
    this.closedAt = null;
    this.bindFailures = [];
  }

  async start() {
    if (this.started) return this;
    for (const client of this.clients) {
      for (const side of ['up', 'down']) {
        const link = new RelayLink({
          clientId: client.id, clientName: client.name, side, sfuHost: this.sfuHost, sfuPort: this.sfuPort,
          seed: this.seed, maxQueue: this.maxQueue, maxPendingDownlink: this.maxPendingDownlink,
          closingRef: this.closingRef,
          onError: entry => {
            if (!this.closingRef.value && this.errors.length < 30) this.errors.push(entry);
            if (this.onError) this.onError(entry);
          },
        });
        try { await link.bind(); } catch (e) {
          this.bindFailures.push({ linkId: link.id, error: scrubAddressLiterals(e?.message || e) });
          try { await link.close(); } catch {}
          for (const l of this.links.values()) { try { await l.close(); } catch {} }
          this.links.clear();
          this.started = false;
          throw new Error(`relay UDP bind failed for ${link.id}: ${scrubAddressLiterals(e?.message || e)}`);
        }
        this.links.set(link.id, link);
      }
    }
    this.started = true;
    this.startedAt = Date.now();
    return this;
  }

  link(clientRef, side) {
    const key = normalizeClientRef(clientRef);
    const client = this.clients.find(c => c.id === key || c.name === key) || (this.clients.find(c => c.id === String(key).replace(/^QA-/, '')) || null);
    const clientId = client ? client.id : key;
    const link = this.links.get(`${clientId}:${side}`);
    if (!link) throw new Error(`unknown relay link ${clientId}:${side} (clients: ${this.clients.map(c => c.id).join(',')})`);
    return link;
  }

  linkList() {
    return [...this.links.values()];
  }

  portFor(clientRef, side) {
    return this.link(clientRef, side).port;
  }

  _resolveTargets(input) {
    const raw = Array.isArray(input?.targets) ? input.targets : (input?.target !== undefined ? [{ target: input.target, side: input.side, direction: input.direction }] : []);
    if (!raw.length) throw new Error('setImpairment requires target/targets');
    const out = [];
    for (const t of raw) {
      const targetRef = t.clientId ?? t.target ?? t.client ?? t.name ?? t.id;
      if (targetRef == null) throw new Error(`impairment target is missing client: ${JSON.stringify(t)}`);
      const client = this.clients.find(c => c.id === normalizeClientRef(targetRef) || c.name === normalizeClientRef(targetRef));
      if (!client) throw new Error(`unknown impairment target client: ${JSON.stringify(targetRef)} (known: ${this.clients.map(c => c.name).join(', ')})`);
      for (const { side, direction } of sideForTarget(t)) {
        const linkId = `${client.id}:${side}`;
        if (!this.links.has(linkId)) throw new Error(`relay link not allocated: ${linkId}`);
        out.push({ clientId: client.id, clientName: client.name, side, direction, linkId });
      }
    }
    // de-duplicate
    const seen = new Set();
    return out.filter(t => { const k = `${t.linkId}|${t.direction}`; if (seen.has(k)) return false; seen.add(k); return true; });
  }

  configureImpairment(input = {}) {
    const { profile, params } = resolveImpairmentParams(input);
    const baseSeed = input.seed !== undefined ? Number(input.seed) : this.seed;
    if (!Number.isFinite(baseSeed)) throw new Error('impairment seed must be a finite number');
    const targets = this._resolveTargets(input);
    this.impairment = { profile, params, seed: baseSeed, targets, active: false, appliedAt: null, clearedAt: null };
    return this.impairmentSnapshot();
  }

  enable() {
    if (!this.impairment.profile || this.impairment.profile === 'none' || !this.impairment.targets?.length) throw new Error('enable() requires configureImpairment()/setImpairment() first');
    for (const link of this.links.values()) link.clearRules({ flush: false });
    const ruleSeeds = [];
    for (const target of this.impairment.targets) {
      const link = this.links.get(target.linkId);
      const ruleSeed = link.setRule(target.direction, { profile: this.impairment.profile, params: this.impairment.params }, this.impairment.seed);
      ruleSeeds.push({ linkId: target.linkId, direction: target.direction, ruleSeed });
    }
    this.impairment.active = true;
    this.impairment.appliedAt = Date.now();
    this.impairment.ruleSeeds = ruleSeeds;
    return this.impairmentSnapshot();
  }

  setImpairment(input = {}) {
    this.configureImpairment(input);
    return { ...this.enable(), counters: this.counters() };
  }

  disable() {
    for (const link of this.links.values()) link.clearRules({ flush: true });
    this.impairment.active = false;
    this.impairment.clearedAt = Date.now();
  }

  clearImpairment() {
    const wasActive = this.impairment.active;
    this.disable();
    const previous = this.impairmentSnapshot();
    this.impairment = { profile: 'none', params: null, seed: this.seed, targets: [], targetLinks: [], active: false, appliedAt: null, clearedAt: Date.now() };
    return { ...previous, cleared: true, wasActive };
  }

  isActive() { return this.impairment.active === true; }

  impairmentSnapshot() {
    const imp = this.impairment;
    return {
      active: imp.active, profile: imp.profile || 'none', params: imp.params ? { ...imp.params } : null,
      seed: imp.seed, targets: (imp.targets || []).map(t => ({ clientId: t.clientId, clientName: t.clientName, side: t.side, direction: t.direction, linkId: t.linkId })),
      ruleSeeds: (imp.ruleSeeds || []).map(r => ({ ...r })),
      appliedAt: imp.appliedAt ? new Date(imp.appliedAt).toISOString() : null,
      clearedAt: imp.clearedAt ? new Date(imp.clearedAt).toISOString() : null,
    };
  }

  counters() {
    const links = {};
    for (const link of this.links.values()) links[link.id] = link.snapshot();
    const aggregate = normalizeCountersShape(Object.fromEntries(Object.entries(links).map(([id, l]) => [id, { counters: l.counters }])));
    return {
      generatedAt: new Date().toISOString(),
      active: this.impairment.active,
      impairment: this.impairmentSnapshot(),
      aggregate,
      links,
      errors: this.errors.slice(),
      candidateRewrite: this.statsProvider ? this.statsProvider() : null,
    };
  }

  snapshot() { return this.counters(); }

  status() {
    const links = {};
    for (const link of this.links.values()) {
      links[link.id] = {
        id: link.id, clientId: link.clientId, clientName: link.clientName, side: link.side, port: link.port,
        browserEndpoint: link.browserEndpoint ? { port: link.browserEndpoint.port, loopback: link.browserEndpoint.loopback, learned: true } : { port: null, loopback: null, learned: false },
        browserHintPort: link.browserHint?.port ?? null,
        activeRules: Object.entries(link.rules).map(([direction, r]) => ({ direction, profile: r.profile })),
        queued: link.pendingCount(),
        errors: link.errors.length,
        forwarded: { uplink: link.counters.uplink.forwarded, downlink: link.counters.downlink.forwarded },
        dropped: { uplink: link.counters.uplink.dropped, downlink: link.counters.downlink.dropped },
      };
    }
    return {
      enabled: true, started: this.started, closed: this.closed, sfuUdpPort: this.sfuPort, seed: this.seed,
      links, impairment: this.impairmentSnapshot(), errors: this.errors.length,
      candidateRewrite: this.statsProvider ? this.statsProvider() : null,
    };
  }

  // Verify every relay UDP port can be bound exclusively after close; proves
  // the relay sockets were actually released (not just `close()` called).
  async verifyPortsFree() {
    const ports = [];
    for (const link of this.links.values()) if (link.port) ports.push({ linkId: link.id, port: link.port });
    const checked = [];
    for (const { linkId, port } of ports) {
      const free = await new Promise(resolve => {
        const s = createSocket({ type: 'udp4', reuseAddr: false });
        let done = false;
        const finish = v => { if (done) return; done = true; try { s.close(); } catch {} resolve(v); };
        s.once('error', () => finish(false));
        try { s.bind({ port, address: RELAY_ADVERTISE_HOST, exclusive: true }, () => finish(true)); } catch { finish(false); }
        setTimeout(() => finish(false), 700);
      });
      checked.push({ linkId, port, free });
    }
    return { checked, allFree: checked.every(x => x.free), count: checked.length };
  }

  async close() {
    if (this.closed) return { closed: true, linksClosed: 0, portsFree: null };
    this.closingRef.value = true;
    this.impairment.active = false;
    const results = [];
    for (const link of this.links.values()) {
      try { results.push(await link.close()); } catch (e) { this.errors.push({ linkId: link.id, where: 'close', code: 'ERR', message: scrubAddressLiterals(e?.message || e) }); }
    }
    this.closed = true;
    this.closedAt = Date.now();
    const ports = await this.verifyPortsFree();
    return {
      closed: true, linksClosed: results.length, links: results.map(r => ({ linkId: r.linkId, closed: r.closed, port: r.port, dropped: r.dropped })),
      portsFree: ports.allFree, portsChecked: ports.count, ports: ports.checked,
      errors: this.errors.length,
    };
  }
}

export function createRelayPool(options) {
  return new RelayPool(options);
}

export default {
  RelayPool, RelayLink, DelayQueue, ImpairmentDecider, XorShift32, createRelayPool,
  classifyDatagram, normalizeProfileName, resolveImpairmentParams, directionDelayApplied,
  diffSnapshotCounters, directionDelta, sumKeys, hashSeed, scrubAddressLiterals, rtpSsrc,
  IMPAIRMENT_PROFILES, DEFAULT_RELAY_SEED, RELAY_ADVERTISE_HOST,
};
