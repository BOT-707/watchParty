const CLIENT_ID_KEY = 'wp-client-id';
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
let fallbackClientId = null;

export const randomId = (bytes = 16) => {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
};

/**
 * A random id for this browser tab. It survives a page refresh (sessionStorage), so the
 * server can give a reconnecting tab its old room slot back instead of saying "room full".
 */
export const getClientId = () => {
  try {
    let id = window.sessionStorage.getItem(CLIENT_ID_KEY);
    if (!id || !CLIENT_ID_RE.test(id)) {
      id = randomId();
      window.sessionStorage.setItem(CLIENT_ID_KEY, id);
    }
    return id;
  } catch {
    if (!fallbackClientId) fallbackClientId = randomId();
    return fallbackClientId;
  }
};
