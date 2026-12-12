import { useEffect, useRef } from 'react';

const HEARTBEAT_MS = 60 * 1000;
const RECENT_INPUT_MS = 5 * 60 * 1000;
const INPUT_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'];

/**
 * Tells the server the user is still here, so it doesn't disconnect them as idle.
 * Someone counts as active while media is playing, while in a call, or for five minutes
 * after any click, key press or scroll. A tab left paused and untouched still times out.
 */
export const useActivityHeartbeat = ({ socket, isPlayingRef, isInCallRef }) => {
  const lastInputRef = useRef(Date.now());
  const lastSentRef = useRef(0);

  useEffect(() => {
    if (!socket) return undefined;

    const send = () => {
      if (!socket.connected) return;
      lastSentRef.current = Date.now();
      socket.emit('activity');
    };

    const isActive = () =>
      Boolean(isPlayingRef?.current) ||
      Boolean(isInCallRef?.current) ||
      Date.now() - lastInputRef.current < RECENT_INPUT_MS;

    const onInput = () => {
      lastInputRef.current = Date.now();
      // Report promptly after a long quiet spell (e.g. right after an idle warning).
      if (Date.now() - lastSentRef.current > HEARTBEAT_MS) send();
    };

    const timer = setInterval(() => {
      if (isActive()) send();
    }, HEARTBEAT_MS);

    INPUT_EVENTS.forEach((e) => window.addEventListener(e, onInput, { passive: true }));
    return () => {
      clearInterval(timer);
      INPUT_EVENTS.forEach((e) => window.removeEventListener(e, onInput));
    };
  }, [socket, isPlayingRef, isInCallRef]);
};
