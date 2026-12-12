export const SERVER_URL = process.env.NEXT_PUBLIC_SERVER_URL || 'http://localhost:5000';

// STUN finds each peer's public address. Peers behind strict NATs or firewalls also
// need a TURN relay: set NEXT_PUBLIC_TURN_URL (comma-separated), _USERNAME and _CREDENTIAL.
const turnUrls = (process.env.NEXT_PUBLIC_TURN_URL || '')
  .split(',')
  .map((u) => u.trim())
  .filter(Boolean);

export const RTC_CONFIG = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    ...(turnUrls.length
      ? [{
          urls: turnUrls,
          username: process.env.NEXT_PUBLIC_TURN_USERNAME || undefined,
          credential: process.env.NEXT_PUBLIC_TURN_CREDENTIAL || undefined,
        }]
      : []),
  ],
};
