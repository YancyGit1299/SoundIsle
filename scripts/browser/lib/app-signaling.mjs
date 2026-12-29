// Minimal loopback signaling stub for the real app.js WebSocket protocol.
// It is NOT an SFU: no media is relayed. It lets the real page run its own
// join -> joined -> begin() flow so audio tests do not need a production server.
export const QA_HELLO = {
  t: 'hello',
  id: 'qa-self',
  pc: true,
  club: true,
  desktop: false,
  public: false,
  globalKey: false,
  h264: true,
  lan: null,
};

export const QA_JOINED = {
  t: 'joined',
  code: 'ABCDEF123456',
  title: 'QA 验收房间',
  ch: 0,
  names: ['第一小队', '第二小队', '第三小队', '第四小队', '第五小队'],
  manager: '',
  members: [],
  ice: [],
};

export function createSignaling(hub, { hello = QA_HELLO, joined = QA_JOINED, onMessage } = {}) {
  const state = {
    helloSent: 0,
    joinRequests: 0,
    offers: [],
    messages: [],
    joined: null,
    clients: 0,
  };
  hub.onConnection(client => {
    state.clients++;
    client.sendJson({ ...hello });
    state.helloSent++;
  });
  hub.onClose(() => { state.clients = Math.max(0, state.clients - 1); });
  hub.onMessage((client, message, raw) => {
    if (!message || typeof message !== 'object') return;
    state.messages.push({ t: message.t, at: Date.now() });
    if (message.t === 'join' || message.t === 'create') {
      state.joinRequests++;
      const payload = {
        ...joined,
        code: message.code || joined.code,
        title: message.title || joined.title,
        ch: Number.isInteger(message.ch) ? message.ch : joined.ch,
      };
      state.joined = payload;
      client.sendJson(payload);
    } else if (message.t === 'offer') {
      state.offers.push({ at: Date.now(), gen: message.gen, sdp: message.sdp });
    }
    if (onMessage) onMessage(client, message, raw);
  });
  return state;
}
