// Loopback-only static server for site/ plus a tiny WebSocket signaling stub.
// No external network, no production endpoints: /stats is explicitly refused.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function encodeFrame(opcode, payload) {
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

// Minimal RFC6455 server side: text frames, ping/pong, close, fragmentation.
export class WsHub {
  constructor() {
    this.clients = new Set();
    this._connHandlers = new Set();
    this._msgHandlers = new Set();
    this._closeHandlers = new Set();
    this.received = [];
  }

  onConnection(fn) { this._connHandlers.add(fn); return () => this._connHandlers.delete(fn); }
  onMessage(fn) { this._msgHandlers.add(fn); return () => this._msgHandlers.delete(fn); }
  onClose(fn) { this._closeHandlers.add(fn); return () => this._closeHandlers.delete(fn); }

  handleUpgrade(req, socket) {
    const key = req.headers['sec-websocket-key'];
    if (!key) { socket.destroy(); return; }
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n'));
    socket.setNoDelay(true);
    const client = {
      socket,
      closed: false,
      sendJson: value => this._send(client, 0x1, Buffer.from(JSON.stringify(value), 'utf8')),
      close: () => { if (!client.closed) { try { this._send(client, 0x8, Buffer.alloc(0)); } catch {} try { socket.end(); } catch {} } },
    };
    this.clients.add(client);
    const state = { buffer: Buffer.alloc(0), fragments: [], fragmentOpcode: 0 };
    socket.on('data', chunk => {
      try {
        this._consume(state, chunk, frame => this._onFrame(client, frame));
      } catch {
        try { socket.destroy(); } catch {}
      }
    });
    const cleanup = () => {
      if (client.closed) return;
      client.closed = true;
      this.clients.delete(client);
      for (const fn of this._closeHandlers) { try { fn(client); } catch {} }
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);
    for (const fn of this._connHandlers) { try { fn(client); } catch {} }
  }

  _send(client, opcode, payload) {
    if (client.socket.destroyed || client.socket.writableEnded) return;
    client.socket.write(encodeFrame(opcode, payload));
  }

  _consume(state, chunk, onFrame) {
    state.buffer = Buffer.concat([state.buffer, chunk]);
    for (;;) {
      if (state.buffer.length < 2) return;
      const b0 = state.buffer[0];
      const b1 = state.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (state.buffer.length < 4) return;
        length = state.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (state.buffer.length < 10) return;
        const big = state.buffer.readBigUInt64BE(2);
        if (big > 16n * 1024n * 1024n) { state.buffer = Buffer.alloc(0); return; }
        length = Number(big);
        offset = 10;
      }
      let mask;
      if (masked) {
        if (state.buffer.length < offset + 4) return;
        mask = state.buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      if (state.buffer.length < offset + length) return;
      const payload = Buffer.from(state.buffer.subarray(offset, offset + length));
      state.buffer = state.buffer.subarray(offset + length);
      if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      if (opcode === 0x8) { onFrame({ opcode, payload, fin }); return; }
      if (opcode === 0x9) { onFrame({ opcode, payload, fin }); continue; }
      if (opcode === 0xa) continue;
      onFrame({ opcode, payload, fin });
    }
  }

  _onFrame(client, frame) {
    if (frame.opcode === 0x8) { client.close(); return; }
    if (frame.opcode === 0x9) { this._send(client, 0xa, frame.payload); return; }
    if (frame.opcode === 0x1 || frame.opcode === 0x2 || frame.opcode === 0x0) {
      const state = client._state || (client._state = { fragments: [], fragmentOpcode: 0 });
      if (frame.opcode !== 0x0) { state.fragments = []; state.fragmentOpcode = frame.opcode; }
      state.fragments.push(frame.payload);
      if (!frame.fin) return;
      const payload = Buffer.concat(state.fragments);
      const opcode = state.fragmentOpcode;
      state.fragments = [];
      state.fragmentOpcode = 0;
      if (opcode !== 0x1) return; // text only
      const text = payload.toString('utf8');
      this.received.push({ text, at: Date.now() });
      let parsed;
      try { parsed = JSON.parse(text); } catch {}
      for (const fn of this._msgHandlers) {
        try { fn(client, parsed ?? text, text); } catch {}
      }
    }
  }

  broadcast(value) {
    const text = JSON.stringify(value);
    for (const client of this.clients) {
      try { client.sendJson(value); } catch {}
    }
    return this.clients.size;
  }

  closeAll() {
    for (const client of [...this.clients]) {
      try { client.close(); } catch {}
    }
  }
}

export async function startStaticServer({ siteDir, hub = new WsHub() } = {}) {
  if (!siteDir) throw new Error('startStaticServer requires siteDir');
  const root = path.resolve(siteDir);
  const requests = [];
  const blocked = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);
    const record = (status, extra = {}) => {
      requests.push({ method: req.method, path: pathname, status, at: Date.now(), ...extra });
    };
    if (pathname === '/stats' || pathname.startsWith('/stats/') || pathname.startsWith('/pc/')) {
      blocked.push({ path: pathname, at: Date.now(), reason: 'forbidden endpoint (not part of browser acceptance)' });
      record(404, { forbidden: true });
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Not part of browser acceptance harness');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      record(405);
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end('Method Not Allowed');
      return;
    }
    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const filePath = path.resolve(root, relative);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      record(403);
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    try {
      const body = await readFile(filePath);
      const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      record(200);
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': body.length,
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'X-QA-Local': '1',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      record(404);
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    }
  });
  server.on('upgrade', (req, socket) => {
    let pathname = '/';
    try { pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname; } catch {}
    if (pathname === '/ws') {
      hub.handleUpgrade(req, socket);
    } else {
      blocked.push({ path: pathname, at: Date.now(), reason: 'unexpected WebSocket upgrade' });
      try { socket.destroy(); } catch {}
    }
  });
  server.on('clientError', (error, socket) => { try { socket.destroy(); } catch {} });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = address.port;
  if (port >= 20000 && port < 47000) {
    // servers.js would activate its desktop /pc/servers flow on this range; avoid it.
    await new Promise(resolve => server.close(resolve));
    return startStaticServer({ siteDir, hub });
  }

  return {
    server,
    hub,
    port,
    host: '127.0.0.1',
    origin: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    requests,
    blocked,
    close: async () => {
      hub.closeAll();
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 1500);
        server.close(() => { clearTimeout(timer); resolve(); });
        server.closeAllConnections?.();
      });
    },
  };
}
