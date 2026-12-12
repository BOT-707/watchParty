import { useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { SERVER_URL } from '../lib/config';

const PING_INTERVAL_MS = 5000;
const CLOCK_SAMPLES = 12;

/**
 * Owns the Socket.io connection while `enabled` is true.
 *
 * Besides the socket it estimates the offset between this browser's clock and the
 * server's from ping/pong round trips. serverNow() lets both peers timestamp playback
 * events on the same clock, so latency compensation isn't thrown off when one
 * computer's clock is a few seconds out.
 */
export const useSocket = (enabled) => {
  const [socket, setSocket] = useState(null);
  const [connectionState, setConnectionState] = useState('connecting');
  const [latency, setLatency] = useState(null);
  const offsetRef = useRef(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const s = io(SERVER_URL, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
      timeout: 10000,
    });
    const samples = [];
    let pingTimer = null;

    const ping = () => {
      if (s.connected) s.emit('ping', { timestamp: Date.now() });
    };

    s.on('connect', () => {
      setConnectionState('connected');
      ping();
      clearInterval(pingTimer);
      pingTimer = setInterval(ping, PING_INTERVAL_MS);
    });

    s.on('disconnect', (reason) => {
      clearInterval(pingTimer);
      // The server ended the session (kicked, replaced): socket.io won't reconnect by itself.
      setConnectionState(reason === 'io server disconnect' || reason === 'io client disconnect' ? 'disconnected' : 'reconnecting');
    });

    s.on('connect_error', () => setConnectionState(s.active ? 'reconnecting' : 'disconnected'));

    s.on('pong', ({ timestamp, serverTimestamp } = {}) => {
      const now = Date.now();
      const rtt = now - timestamp;
      if (!Number.isFinite(rtt) || rtt < 0 || !Number.isFinite(serverTimestamp)) return;
      setLatency(Math.round(rtt / 2));
      samples.push({ rtt, offset: serverTimestamp - (timestamp + rtt / 2) });
      if (samples.length > CLOCK_SAMPLES) samples.shift();
      // The sample with the shortest round trip gives the most accurate offset.
      const best = samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
      offsetRef.current = best.offset;
    });

    setSocket(s);
    setConnectionState('connecting');

    return () => {
      clearInterval(pingTimer);
      s.removeAllListeners();
      s.disconnect();
      setSocket(null);
    };
  }, [enabled]);

  const serverNow = useCallback(() => Date.now() + offsetRef.current, []);

  return { socket, connectionState, latency, serverNow };
};
