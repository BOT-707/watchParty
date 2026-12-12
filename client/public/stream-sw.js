/* WatchTogether stream service worker.
 *
 * Serves /__wp_stream/<fileId>/<name> to the <video> element while the file is still
 * arriving from the partner. The bytes come from the page that is receiving the file
 * (lib/transfer/streamServer.js), over a MessageChannel. Everything else goes to the
 * network untouched.
 */

const PREFIX = '/__wp_stream/';
const OPEN_TIMEOUT_MS = 4000;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (msg && msg.type === 'wp-claim') event.waitUntil(self.clients.claim());
  // 'wp-keepalive' needs no reply: receiving the message keeps the worker running.
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(PREFIX)) return;
  event.respondWith(handleStream(event, url));
});

const parseRange = (header) => {
  if (!header) return {};
  const match = /^bytes=(\d*)-(\d*)/.exec(header.trim());
  if (!match) return {};
  if (match[1] === '' && match[2] !== '') return { suffix: Number(match[2]) };
  return {
    start: match[1] === '' ? 0 : Number(match[1]),
    end: match[2] === '' ? undefined : Number(match[2]),
  };
};

const candidateClients = async (clientId) => {
  const list = [];
  if (clientId) {
    const client = await self.clients.get(clientId);
    if (client) list.push(client);
  }
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  all.forEach((c) => {
    if (!list.some((x) => x.id === c.id)) list.push(c);
  });
  return list;
};

const buildResponse = (port, info, isRangeRequest) => {
  let pending = null;
  port.onmessage = (event) => {
    const msg = event.data;
    const waiter = pending;
    pending = null;
    if (!waiter || !msg) return;
    if (msg.type === 'chunk') waiter.resolve(new Uint8Array(msg.data));
    else if (msg.type === 'end') waiter.resolve(null);
    else waiter.reject(new Error(msg.message || 'Stream error'));
  };

  const body = new ReadableStream({
    pull(controller) {
      return new Promise((resolve, reject) => {
        pending = { resolve, reject };
        port.postMessage({ type: 'pull' });
      }).then(
        (chunk) => {
          if (chunk) controller.enqueue(chunk);
          else {
            controller.close();
            port.close();
          }
        },
        (err) => {
          controller.error(err);
          port.close();
        }
      );
    },
    cancel() {
      try { port.postMessage({ type: 'cancel' }); } catch (e) { /* page gone */ }
      port.close();
    },
  });

  const headers = {
    'Content-Type': info.mimeType || 'application/octet-stream',
    'Content-Length': String(info.end - info.start + 1),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  if (isRangeRequest) headers['Content-Range'] = `bytes ${info.start}-${info.end}/${info.size}`;
  return new Response(body, { status: isRangeRequest ? 206 : 200, headers });
};

const openOnClient = (client, request) =>
  new Promise((resolve) => {
    const channel = new MessageChannel();
    const port = channel.port1;
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      port.close();
      settle(null);
    }, OPEN_TIMEOUT_MS);

    port.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === 'missing') {
        port.close();
        settle(null);
      } else if (msg.type === 'unsatisfiable') {
        port.close();
        settle(new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${msg.size}` } }));
      } else if (msg.type === 'ok') {
        settle(buildResponse(port, msg, request.isRangeRequest));
      }
    };
    client.postMessage({ type: 'wp-stream-open', ...request }, [channel.port2]);
  });

const handleStream = async (event, url) => {
  const fileId = decodeURIComponent(url.pathname.slice(PREFIX.length).split('/')[0] || '');
  const rangeHeader = event.request.headers.get('range');
  const request = { fileId, isRangeRequest: Boolean(rangeHeader), ...parseRange(rangeHeader) };
  const clients = await candidateClients(event.clientId || event.resultingClientId);
  for (const client of clients) {
    const response = await openOnClient(client, request);
    if (response) return response;
  }
  return new Response('This stream is not available. Reload the room page.', { status: 404 });
};
