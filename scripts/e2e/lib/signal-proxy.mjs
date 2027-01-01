// Test-only WebSocket signaling proxy for the five-client local-SFU harness
// (Phase 3, WEB-E2E-08..10). It sits between the loopback front door and the
// local SFU's TLS WebSocket endpoint, parses JSON signaling frames in both
// directions (client->server frames are masked, server->client unmasked;
// fragmentation, ping/pong and close are handled) and rewrites ONLY the
// candidate address/port of:
//   client -> SFU  offer SDP (up PC), answer SDP (down PC), ice candidates
//   SFU -> client  answer SDP (up PC), offer SDP (down PC), ice candidates
// to the per-client x per-PeerConnection local UDP relay endpoint.
//
// ICE ufrag/pwd, DTLS fingerprints, m-lines and all other JSON frames are left
// untouched. Non-JSON frames and WebSocket control frames are forwarded as-is.
// No raw candidates, SDP, ufrag/pwd or credentials are stored in stats; only
// counts, ports and booleans.
import { connect as tlsConnect } from 'node:tls';
import { randomBytes } from 'node:crypto';
import { RELAY_ADVERTISE_HOST } from './udp-relay.mjs';

const CANDIDATE_RE = /^candidate:(\S+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(\S+)\s+(\d+)\s+typ\s+(\S+)([\s\S]*)$/;
const SDP_CANDIDATE_LINE_RE = /(^|\r?\n)a=(candidate:[^\r\n]*)/g;

// Rewrite one SDP/ICE candidate string. Only protocol `udp` is rewritten; TCP
// candidates and malformed lines are returned unchanged. Returns the original
// address/port (for the relay's diagnostic endpoint hint) but callers must not
// persist raw candidates.
export function rewriteCandidateString(candidate, { address = RELAY_ADVERTISE_HOST, port } = {}) {
  if (typeof candidate !== 'string' || !candidate.startsWith('candidate:')) return { candidate, rewritten: false, original: null, reason: 'not-candidate' };
  if (!Number.isInteger(port) || port <= 0) return { candidate, rewritten: false, original: null, reason: 'bad-target-port' };
  const m = CANDIDATE_RE.exec(candidate);
  if (!m) return { candidate, rewritten: false, original: null, reason: 'unparsed' };
  const [, foundation, component, protocol, priority, origAddr, origPortStr, type, rest] = m;
  const original = { address: origAddr, port: Number(origPortStr), protocol: protocol.toLowerCase(), type };
  if (protocol.toLowerCase() !== 'udp') return { candidate, rewritten: false, original, reason: 'non-udp' };
  if (origAddr === address && Number(origPortStr) === port) return { candidate, rewritten: false, original, reason: 'already-relay' };
  const next = `candidate:${foundation} ${component} ${protocol} ${priority} ${address} ${port} typ ${type}${rest}`;
  return { candidate: next, rewritten: true, original };
}

// Rewrite every `a=candidate:` UDP line in an SDP blob; every other byte is
// preserved (including m-lines, ufrag/pwd, fingerprint, line endings).
export function rewriteSdpCandidates(sdp, target = {}) {
  if (typeof sdp !== 'string') return { sdp, rewritten: 0, originals: [] };
  const originals = [];
  let rewritten = 0;
  const out = sdp.replace(SDP_CANDIDATE_LINE_RE, (whole, lead, candidate) => {
    const r = rewriteCandidateString(candidate, target);
    if (!r.rewritten) return whole;
    rewritten++;
    if (r.original) originals.push(r.original);
    return `${lead}a=${r.candidate}`;
  });
  return { sdp: out, rewritten, originals };
}

export function rewriteIceCandidateObject(candidate, target = {}) {
  if (!candidate || typeof candidate !== 'object' || typeof candidate.candidate !== 'string') return { candidate, rewritten: false, original: null };
  const r = rewriteCandidateString(candidate.candidate, target);
  if (!r.rewritten) return { candidate, rewritten: false, original: r.original };
  return { candidate: { ...candidate, candidate: r.candidate }, rewritten: true, original: r.original };
}

// Count/strip statistics helper for tests: how many UDP candidates exist in SDP.
export function countSdpCandidates(sdp) {
  let total = 0, udp = 0;
  if (typeof sdp !== 'string') return { total, udp };
  for (const m of sdp.matchAll(/(?:^|\r?\n)a=(candidate:[^\r\n]*)/g)) {
    total++;
    if (/^\S+ \d+ udp /i.test(m[1].replace(/^candidate:/, ''))) udp++;
  }
  return { total, udp };
}

// Minimal RFC 6455 frame parser. Handles arbitrary chunking, 16/64-bit lengths,
// masking, and returns raw frames too (control frames are forwarded verbatim).
export class WsFrameParser {
  constructor({ maxFrameBytes = 1 << 20 } = {}) {
    this.maxFrameBytes = maxFrameBytes;
    this.buffer = Buffer.alloc(0);
  }
  push(chunk) {
    if (!chunk || !chunk.length) return [];
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : Buffer.from(chunk);
    const frames = [];
    for (;;) {
      const frame = this._next();
      if (!frame) break;
      frames.push(frame);
    }
    return frames;
  }
  _next() {
    const buf = this.buffer;
    if (buf.length < 2) return null;
    const b0 = buf[0], b1 = buf[1];
    const fin = !!(b0 & 0x80);
    const rsv = (b0 & 0x70) >> 4;
    const opcode = b0 & 0x0f;
    const masked = !!(b1 & 0x80);
    let len = b1 & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (buf.length < 4) return null;
      len = buf.readUInt16BE(2); offset = 4;
    } else if (len === 127) {
      if (buf.length < 10) return null;
      const hi = buf.readUInt32BE(2), lo = buf.readUInt32BE(6);
      len = hi * 2 ** 32 + lo; offset = 10;
    }
    if (!Number.isFinite(len) || len > this.maxFrameBytes) throw new Error(`websocket frame too large (${len} bytes)`);
    let maskKey = null;
    if (masked) {
      if (buf.length < offset + 4) return null;
      maskKey = buf.subarray(offset, offset + 4); offset += 4;
    }
    if (buf.length < offset + len) return null;
    const raw = Buffer.from(buf.subarray(0, offset + len));
    let payload = Buffer.from(buf.subarray(offset, offset + len));
    if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3];
    this.buffer = buf.subarray(offset + len);
    return { fin, rsv, opcode, masked, payload, raw };
  }
}

export function encodeWsFrame(payload, { opcode = 0x1, mask = false, fin = true } = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ''), 'utf8');
  const len = data.length;
  let headerLen = 2, lenCode = len;
  if (len >= 126 && len <= 0xffff) { lenCode = 126; headerLen = 4; }
  else if (len > 0xffff) { lenCode = 127; headerLen = 10; }
  const maskLen = mask ? 4 : 0;
  const header = Buffer.alloc(headerLen + maskLen);
  header[0] = (fin ? 0x80 : 0) | (opcode & 0x0f);
  header[1] = (mask ? 0x80 : 0) | lenCode;
  if (lenCode === 126) header.writeUInt16BE(len, 2);
  else if (lenCode === 127) { header.writeUInt32BE(0, 2); header.writeUInt32BE(len, 6); }
  if (!mask) return Buffer.concat([header, data]);
  const key = randomBytes(4);
  key.copy(header, headerLen);
  const body = Buffer.from(data);
  for (let i = 0; i < body.length; i++) body[i] ^= key[i & 3];
  return Buffer.concat([header, body]);
}

export function encodeJsonFrame(obj, { mask = false } = {}) {
  return encodeWsFrame(Buffer.from(JSON.stringify(obj), 'utf8'), { opcode: 0x1, mask });
}

function scrub(text) {
  return String(text ?? '').replace(/(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g, '<redacted-ip>');
}

function emptyRewriteStats() {
  return {
    mode: 'candidate-rewrite',
    connectionsOpened: 0, connectionsClosed: 0, activeConnections: 0,
    clientFrames: 0, serverFrames: 0,
    clientJsonFrames: 0, serverJsonFrames: 0,
    bindings: [],
    clientOfferRewrites: 0, clientAnswerRewrites: 0, clientIceRewrites: 0,
    sfuAnswerRewrites: 0, sfuOfferRewrites: 0, sfuIceRewrites: 0,
    candidateLinesRewritten: 0, candidateObjectsRewritten: 0,
    unmappedCandidateFrames: 0,
    controlFrames: { ping: 0, pong: 0, close: 0, other: 0 },
    fragmentReassemblies: 0,
    errors: [],
  };
}

export class SignalingProxy {
  constructor({ relay, clients = [], sfuHost = '127.0.0.1', sfuTcpPort, inviteToken, onError = null } = {}) {
    if (!relay) throw new Error('SignalingProxy requires relay');
    if (!Number.isInteger(sfuTcpPort) || sfuTcpPort <= 0) throw new Error('SignalingProxy requires sfuTcpPort');
    this.relay = relay;
    this.clients = clients.map(c => ({ id: c.id, name: c.name || c.id }));
    this.sfuHost = sfuHost;
    this.sfuTcpPort = sfuTcpPort;
    this.inviteToken = inviteToken;
    this.onError = onError;
    this.connections = new Set();
    this.connSeq = 0;
    this.closing = false;
    this.stats = emptyRewriteStats();
  }

  _recordError(message) {
    const text = scrub(message);
    if (this.stats.errors.length < 25) this.stats.errors.push(text);
    if (this.onError) this.onError(text);
  }

  statsSnapshot() {
    const s = this.stats;
    return { ...s, controlFrames: { ...s.controlFrames }, bindings: s.bindings.map(b => ({ ...b })), errors: s.errors.slice() };
  }

  _clientById(ref) {
    return this.clients.find(c => c.id === ref || c.name === ref) || null;
  }

  _unboundClients(exceptConn) {
    const bound = new Set();
    for (const c of this.connections) if (c !== exceptConn && c.clientId) bound.add(c.clientId);
    return this.clients.filter(c => !bound.has(c.id));
  }

  _bind(conn, client, by) {
    conn.clientId = client.id;
    conn.boundBy = by;
    conn.boundAt = Date.now();
    this.stats.bindings.push({ connection: conn.id, clientId: client.id, by });
  }

  _bindByJoin(conn, msg) {
    if (conn.clientId) return;
    const name = typeof msg?.name === 'string' ? msg.name.trim() : '';
    let client = name ? this._clientById(name) : null;
    let by = 'join-name';
    if (!client) { client = this._unboundClients(conn)[0] || null; by = 'join-fallback-order'; }
    if (client) this._bind(conn, client, by);
  }

  _bindFallback(conn) {
    if (conn.clientId) return this._clientById(conn.clientId);
    const client = this._unboundClients(conn)[0] || null;
    if (client) this._bind(conn, client, 'first-candidate-fallback');
    return client;
  }

  handleUpgrade(req, socket, head) {
    if (this.closing) { try { socket.destroy(); } catch {} return; }
    try {
      const key = req.headers['sec-websocket-key'];
      if (!key) { try { socket.destroy(); } catch {} return; }
      const conn = {
        id: ++this.connSeq, clientId: null, boundBy: null, boundAt: null,
        socket, upstream: null, handshakeDone: false, closed: false,
        clientParser: new WsFrameParser(), serverParser: new WsFrameParser(),
        clientState: { frag: null }, serverState: { frag: null },
        pendingClient: head && head.length ? Buffer.from(head) : null,
        frames: { client: 0, server: 0 }, lastError: null,
      };
      this.connections.add(conn);
      this.stats.connectionsOpened++;
      this.stats.activeConnections = this.connections.size;
      socket.pause();
      try { socket.setNoDelay?.(true); } catch {}
      const upstream = tlsConnect({ host: this.sfuHost, port: this.sfuTcpPort, rejectUnauthorized: false });
      upstream.setNoDelay(true);
      conn.upstream = upstream;
      let headerBuf = Buffer.alloc(0);

      const closeConn = () => {
        if (conn.closed) return;
        conn.closed = true;
        this.connections.delete(conn);
        this.stats.connectionsClosed++;
        this.stats.activeConnections = this.connections.size;
        try { upstream.destroy(); } catch {}
        try { socket.destroy(); } catch {}
      };

      const writeToClient = buf => {
        if (conn.closed) return;
        try { socket.write(buf, err => { if (err) conn.lastError = err; }); } catch (e) { conn.lastError = e; }
      };
      const writeToServer = buf => {
        if (conn.closed) return;
        try { upstream.write(buf, err => { if (err) { conn.lastError = err; this._recordError(`upstream write: ${err?.code || err?.message || err}`); } }); } catch (e) { conn.lastError = e; }
      };

      const forwardControl = (frame, toServer) => {
        if (frame.opcode === 0x9) this.stats.controlFrames.ping++;
        else if (frame.opcode === 0xa) this.stats.controlFrames.pong++;
        else if (frame.opcode === 0x8) this.stats.controlFrames.close++;
        else this.stats.controlFrames.other++;
        if (toServer) writeToServer(frame.raw); else writeToClient(frame.raw);
      };

      const reassemble = (state, frame, sideLabel) => {
        if (frame.opcode === 0x0) {
          if (!state.frag) throw new Error(`${sideLabel}: unexpected websocket continuation frame`);
          state.frag.chunks.push(frame.payload);
          state.frag.bytes += frame.payload.length;
          if (state.frag.bytes > (1 << 20)) throw new Error(`${sideLabel}: fragmented websocket message too large`);
          if (!frame.fin) return null;
          const payload = Buffer.concat(state.frag.chunks);
          const opcode = state.frag.opcode;
          state.frag = null;
          this.stats.fragmentReassemblies++;
          return { opcode, payload };
        }
        if (frame.opcode === 0x1 || frame.opcode === 0x2) {
          if (state.frag) throw new Error(`${sideLabel}: new websocket data frame before fragmented message completed`);
          if (frame.fin) return { opcode: frame.opcode, payload: frame.payload };
          state.frag = { opcode: frame.opcode, chunks: [frame.payload], bytes: frame.payload.length };
          return null;
        }
        throw new Error(`${sideLabel}: unexpected websocket opcode ${frame.opcode}`);
      };

      const handleMessage = (connRef, toServer, opcode, payload) => {
        const sideLabel = toServer ? 'client' : 'sfu';
        let changed = false;
        let outPayload = payload;
        let outOpcode = opcode;
        if (opcode === 0x1) {
          let msg = null;
          try { msg = JSON.parse(payload.toString('utf8')); } catch {}
          if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
            if (toServer) {
              this.stats.clientJsonFrames++;
              const r = this._rewriteClientMessage(connRef, msg);
              if (r.changed) { changed = true; outPayload = Buffer.from(JSON.stringify(r.message), 'utf8'); outOpcode = 0x1; }
            } else {
              this.stats.serverJsonFrames++;
              const r = this._rewriteServerMessage(connRef, msg);
              if (r.changed) { changed = true; outPayload = Buffer.from(JSON.stringify(r.message), 'utf8'); outOpcode = 0x1; }
            }
          }
        }
        const frame = changed
          ? encodeWsFrame(outPayload, { opcode: outOpcode, mask: toServer })
          : encodeWsFrame(payload, { opcode, mask: toServer });
        if (toServer) writeToServer(frame); else writeToClient(frame);
      };

      const feedClient = chunk => {
        let frames;
        try { frames = conn.clientParser.push(chunk); } catch (e) { this._recordError(`client frame parse: ${e?.message || e}`); closeConn(); return; }
        for (const frame of frames) {
          if (frame.rsv !== 0) { this._recordError('client frame has unexpected RSV bits (compression not negotiated)'); closeConn(); return; }
          conn.frames.client++;
          this.stats.clientFrames++;
          if (frame.opcode >= 0x8) { forwardControl(frame, true); continue; }
          try {
            const full = reassemble(conn.clientState, frame, 'client');
            if (full) handleMessage(conn, true, full.opcode, full.payload);
          } catch (e) { this._recordError(e?.message || e); closeConn(); return; }
        }
      };

      const feedServer = chunk => {
        let frames;
        try { frames = conn.serverParser.push(chunk); } catch (e) { this._recordError(`sfu frame parse: ${e?.message || e}`); closeConn(); return; }
        for (const frame of frames) {
          if (frame.rsv !== 0) { this._recordError('sfu frame has unexpected RSV bits (compression not negotiated)'); closeConn(); return; }
          conn.frames.server++;
          this.stats.serverFrames++;
          if (frame.opcode >= 0x8) { forwardControl(frame, false); continue; }
          try {
            const full = reassemble(conn.serverState, frame, 'sfu');
            if (full) handleMessage(conn, false, full.opcode, full.payload);
          } catch (e) { this._recordError(e?.message || e); closeConn(); return; }
        }
      };

      upstream.once('secureConnect', () => {
        const request = [
          'GET /ws HTTP/1.1',
          `Host: 127.0.0.1:${this.sfuTcpPort}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          `Origin: https://127.0.0.1:${this.sfuTcpPort}`,
          `Authorization: Bearer ${this.inviteToken}`,
          '', '',
        ].join('\r\n');
        try { upstream.write(request); } catch (e) { this._recordError(`upstream handshake write: ${e?.code || e?.message || e}`); closeConn(); }
      });

      upstream.on('data', chunk => {
        if (conn.closed) return;
        if (!conn.handshakeDone) {
          headerBuf = Buffer.concat([headerBuf, chunk]);
          const idx = headerBuf.indexOf('\r\n\r\n');
          if (idx < 0) {
            if (headerBuf.length > 64 * 1024) { this._recordError('upstream handshake response too large'); closeConn(); }
            return;
          }
          const header = headerBuf.subarray(0, idx + 4);
          const rest = headerBuf.subarray(idx + 4);
          const headerText = header.toString('latin1');
          writeToClient(header);
          if (!/^HTTP\/1\.1 101\b/.test(headerText)) {
            this._recordError(`upstream websocket upgrade rejected (${headerText.split('\r\n')[0].slice(0, 80)})`);
            closeConn();
            return;
          }
          conn.handshakeDone = true;
          if (conn.pendingClient?.length) { const p = conn.pendingClient; conn.pendingClient = null; feedClient(p); }
          if (rest.length) feedServer(rest);
          try { socket.resume(); } catch {}
          return;
        }
        feedServer(chunk);
      });

      socket.on('data', chunk => {
        if (conn.closed) return;
        if (!conn.handshakeDone) {
          conn.pendingClient = conn.pendingClient ? Buffer.concat([conn.pendingClient, chunk]) : Buffer.from(chunk);
          return;
        }
        feedClient(chunk);
      });
      upstream.on('error', e => {
        if (conn.closed) return;
        this._recordError(`upstream: ${e?.code || e?.message || e}`);
        closeConn();
      });
      socket.on('error', e => {
        if (conn.closed) return;
        this._recordError(`client socket: ${e?.code || e?.message || e}`);
        closeConn();
      });
      socket.on('close', () => closeConn());
      upstream.on('close', () => { if (conn.handshakeDone) closeConn(); else if (!conn.closed) { this._recordError('upstream closed before websocket handshake completed'); closeConn(); } });
    } catch (e) {
      this._recordError(`upgrade: ${e?.message || e}`);
      try { socket.destroy(); } catch {}
    }
  }

  _rewriteClientMessage(conn, msg) {
    const t = msg.t;
    if (t === 'join') { this._bindByJoin(conn, msg); return { changed: false }; }
    if (t !== 'offer' && t !== 'answer' && t !== 'ice') return { changed: false };
    if (!conn.clientId) this._bindFallback(conn);
    if (!conn.clientId) { this.stats.unmappedCandidateFrames++; return { changed: false }; }
    const side = t === 'offer' ? 'up' : t === 'answer' ? 'down' : (msg.side === 'down' ? 'down' : 'up');
    const link = this.relay.link(conn.clientId, side);
    const target = { address: RELAY_ADVERTISE_HOST, port: link.port };
    if (t === 'offer' || t === 'answer') {
      if (!msg.sdp || typeof msg.sdp.sdp !== 'string') return { changed: false };
      const r = rewriteSdpCandidates(msg.sdp.sdp, target);
      if (r.originals && r.originals.length) link.setBrowserHint(r.originals[0]);
      if (!r.rewritten) return { changed: false };
      this.stats.candidateLinesRewritten += r.rewritten;
      if (t === 'offer') this.stats.clientOfferRewrites++; else this.stats.clientAnswerRewrites++;
      return { changed: true, message: { ...msg, sdp: { ...msg.sdp, sdp: r.sdp } } };
    }
    if (!msg.candidate || typeof msg.candidate !== 'object') return { changed: false };
    const r = rewriteIceCandidateObject(msg.candidate, target);
    if (r.original) link.setBrowserHint(r.original);
    if (!r.rewritten) return { changed: false };
    this.stats.candidateObjectsRewritten++;
    this.stats.clientIceRewrites++;
    return { changed: true, message: { ...msg, candidate: r.candidate } };
  }

  _rewriteServerMessage(conn, msg) {
    const t = msg.t;
    if (t !== 'answer' && t !== 'offer' && t !== 'ice') return { changed: false };
    if (!conn.clientId) this._bindFallback(conn);
    if (!conn.clientId) { this.stats.unmappedCandidateFrames++; return { changed: false }; }
    const side = t === 'answer' ? 'up' : t === 'offer' ? 'down' : (msg.side === 'down' ? 'down' : 'up');
    const link = this.relay.link(conn.clientId, side);
    const target = { address: RELAY_ADVERTISE_HOST, port: link.port };
    if (t === 'answer' || t === 'offer') {
      if (!msg.sdp || typeof msg.sdp.sdp !== 'string') return { changed: false };
      const r = rewriteSdpCandidates(msg.sdp.sdp, target);
      if (!r.rewritten) return { changed: false };
      this.stats.candidateLinesRewritten += r.rewritten;
      if (t === 'answer') this.stats.sfuAnswerRewrites++; else this.stats.sfuOfferRewrites++;
      return { changed: true, message: { ...msg, sdp: { ...msg.sdp, sdp: r.sdp } } };
    }
    if (!msg.candidate || typeof msg.candidate !== 'object') return { changed: false };
    const r = rewriteIceCandidateObject(msg.candidate, target);
    if (!r.rewritten) return { changed: false };
    this.stats.candidateObjectsRewritten++;
    this.stats.sfuIceRewrites++;
    return { changed: true, message: { ...msg, candidate: r.candidate } };
  }

  async close() {
    this.closing = true;
    for (const conn of [...this.connections]) {
      try { conn.upstream?.destroy(); } catch {}
      try { conn.socket?.destroy(); } catch {}
      conn.closed = true;
    }
    this.connections.clear();
    this.stats.activeConnections = 0;
    return this.statsSnapshot();
  }
}

export function createSignalingProxy(options) {
  return new SignalingProxy(options);
}

export default {
  SignalingProxy, createSignalingProxy, WsFrameParser, encodeWsFrame, encodeJsonFrame,
  rewriteCandidateString, rewriteSdpCandidates, rewriteIceCandidateObject, countSdpCandidates,
};
