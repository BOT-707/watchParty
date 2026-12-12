/**
 * Page side of progressive playback.
 *
 * The <video> element plays a URL like /__wp_stream/<fileId>/<name>. The service worker
 * (public/stream-sw.js) intercepts the browser's byte-range requests for it and asks this
 * page for the bytes over a MessageChannel. We answer from the BlockStore, waiting for
 * (and asking the sender to jump to) any block that hasn't arrived yet.
 */

const NEED_RETRY_MS = 3000;
const providers = new Map(); // fileId -> { store, onNeed }
let listening = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const serve = (provider, request, port) => {
  const { store, onNeed } = provider;
  const size = store.size;
  let start;
  let end;
  if (Number.isFinite(request.suffix)) {
    start = Math.max(0, size - request.suffix);
    end = size - 1;
  } else {
    start = Number.isFinite(request.start) ? request.start : 0;
    end = Number.isFinite(request.end) ? Math.min(request.end, size - 1) : size - 1;
  }
  if (start < 0 || start >= size || end < start) {
    port.postMessage({ type: 'unsatisfiable', size });
    port.close();
    return;
  }

  const controller = new AbortController();
  let position = start;
  let busy = false;

  port.postMessage({ type: 'ok', size, mimeType: store.mimeType, start, end });

  const nextChunk = async () => {
    if (position > end) {
      port.postMessage({ type: 'end' });
      return;
    }
    const block = Math.floor(position / store.blockSize);
    while (!store.has(block)) {
      if (store.destroyed) throw new Error('The file is no longer available');
      onNeed(position);
      await Promise.race([store.waitFor(block, controller.signal), sleep(NEED_RETRY_MS)]);
      if (controller.signal.aborted) return;
    }
    const bytes = await store.read(block);
    if (controller.signal.aborted) return;
    const blockStart = block * store.blockSize;
    const from = position - blockStart;
    const to = Math.min(bytes.length, end + 1 - blockStart);
    const chunk = bytes.slice(from, to); // a copy we can transfer
    position += chunk.length;
    port.postMessage({ type: 'chunk', data: chunk.buffer }, [chunk.buffer]);
  };

  port.onmessage = (event) => {
    const msg = event.data;
    if (!msg) return;
    if (msg.type === 'cancel') {
      controller.abort();
      port.close();
      return;
    }
    if (msg.type !== 'pull' || busy) return;
    busy = true;
    nextChunk()
      .catch((err) => {
        if (!controller.signal.aborted) {
          port.postMessage({ type: 'error', message: (err && err.message) || 'Stream error' });
        }
      })
      .finally(() => {
        busy = false;
      });
  };
};

const onWorkerMessage = (event) => {
  const msg = event.data;
  if (!msg || msg.type !== 'wp-stream-open') return;
  const port = event.ports && event.ports[0];
  if (!port) return;
  const provider = providers.get(msg.fileId);
  if (!provider || provider.store.destroyed) {
    port.postMessage({ type: 'missing' });
    port.close();
    return;
  }
  serve(provider, msg, port);
};

/** Makes a received file playable at its stream URL. Returns an unregister function. */
export const registerStream = (fileId, provider) => {
  if (!listening && typeof navigator !== 'undefined' && navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener('message', onWorkerMessage);
    navigator.serviceWorker.startMessages();
    listening = true;
  }
  providers.set(fileId, provider);
  return () => {
    if (providers.get(fileId) === provider) providers.delete(fileId);
  };
};
