/**
 * Works out a socket's client IP, honouring TRUST_PROXY the same way Express does
 * for HTTP requests: with N trusted proxies, the client is the Nth address from the
 * right of X-Forwarded-For. With no trusted proxies the header is ignored, because
 * anyone can send it.
 */
const socketIp = (socket, trustProxy) => {
  const remote = socket.handshake.address || 'unknown';
  if (!trustProxy) return remote;
  const header = socket.handshake.headers['x-forwarded-for'];
  if (typeof header !== 'string' || !header) return remote;
  const chain = [...header.split(',').map((s) => s.trim()).filter(Boolean), remote];
  return chain[Math.max(0, chain.length - 1 - trustProxy)] || remote;
};

module.exports = { socketIp };
