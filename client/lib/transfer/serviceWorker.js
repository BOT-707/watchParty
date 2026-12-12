/**
 * Registers public/stream-sw.js and waits until it controls this page.
 * Resolves true when progressive playback is possible, false otherwise
 * (no service worker support, insecure origin, private mode, ...). In that case the
 * receiver falls back to playing once the whole file has arrived.
 *
 * Add ?nostream to a room URL (or set localStorage "wp-disable-stream" to "1")
 * to force that fallback for testing.
 */

const WAIT_MS = 5000;
const KEEPALIVE_MS = 15000;
let ready = null;

const streamingDisabled = () => {
  try {
    return (
      window.localStorage.getItem('wp-disable-stream') === '1' ||
      new URLSearchParams(window.location.search).has('nostream')
    );
  } catch {
    return false;
  }
};

const waitForController = (registration) =>
  new Promise((resolve) => {
    if (navigator.serviceWorker.controller) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => resolve(Boolean(navigator.serviceWorker.controller)), WAIT_MS);
    navigator.serviceWorker.addEventListener(
      'controllerchange',
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      { once: true }
    );
    // A hard-reloaded page starts uncontrolled; ask the active worker to claim it.
    const ask = (worker) => worker && worker.postMessage({ type: 'wp-claim' });
    if (registration.active) ask(registration.active);
    else {
      const worker = registration.installing || registration.waiting;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'activated') ask(worker);
      });
    }
  });

export const ensureStreamWorker = () => {
  if (ready) return ready;
  ready = (async () => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !window.isSecureContext) return false;
    if (streamingDisabled()) return false;
    try {
      const registration = await navigator.serviceWorker.register('/stream-sw.js', { scope: '/' });
      return await waitForController(registration);
    } catch (err) {
      console.warn('Progressive playback unavailable:', err && err.message);
      return false;
    }
  })();
  return ready;
};

/** Browsers stop idle service workers; a periodic message keeps it alive during playback. */
export const keepStreamWorkerAlive = () => {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker) return () => {};
  const id = setInterval(() => {
    navigator.serviceWorker.controller?.postMessage({ type: 'wp-keepalive' });
  }, KEEPALIVE_MS);
  return () => clearInterval(id);
};
