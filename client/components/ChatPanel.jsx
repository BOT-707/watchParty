import { useState, useRef, useEffect, useCallback } from 'react';
import { format } from 'date-fns';
import { SendHorizontal } from 'lucide-react';
import SeatDot from './SeatDot';
import { seatName } from '../lib/seats';

const MAX_LENGTH = 500;
const SHOW_COUNTER_FROM = 400;

export default function ChatPanel({ socket, mySocketId, othersPresent, onIncomingMessage }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const listRef = useRef(null);
  const inputRef = useRef(null);
  // Follow new messages while the list is scrolled to the end; leave it alone while
  // someone reads back. Scrolls the list itself only, never the page around it.
  const stickRef = useRef(true);

  const toBottom = useCallback(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  const onListScroll = () => {
    const el = listRef.current;
    if (el && el.clientHeight > 0) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  useEffect(() => {
    if (stickRef.current) toBottom();
  }, [messages, toBottom]);

  // Turning the phone, opening the panel or the keyboard showing all resize the list.
  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (stickRef.current) toBottom();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [toBottom]);

  const onIncomingRef = useRef(onIncomingMessage);
  onIncomingRef.current = onIncomingMessage;
  const systemId = useRef(0);

  useEffect(() => {
    if (!socket) return undefined;

    const addSystem = (message) => {
      systemId.current += 1;
      setMessages((prev) => [
        ...prev,
        { id: `sys-${systemId.current}`, type: 'system', message, timestamp: Date.now() },
      ]);
    };

    const handleMessage = (data) => {
      if (!data || typeof data.message !== 'string') return;
      const isOwn = data.fromSocketId === mySocketId;
      setMessages((prev) => [...prev, { ...data, isOwn }]);
      if (!isOwn) onIncomingRef.current?.();
    };

    const handleUserJoined = ({ seat, rejoined } = {}) => {
      addSystem(`${seatName(seat)} ${rejoined ? 'reconnected' : 'joined'}`);
    };

    const handleUserLeft = ({ seat } = {}) => addSystem(`${seatName(seat)} left`);

    socket.on('chat-message', handleMessage);
    socket.on('user-joined', handleUserJoined);
    socket.on('user-left', handleUserLeft);

    return () => {
      socket.off('chat-message', handleMessage);
      socket.off('user-joined', handleUserJoined);
      socket.off('user-left', handleUserLeft);
    };
  }, [socket, mySocketId]);

  const sendMessage = useCallback(() => {
    if (!input.trim() || !socket) return;
    socket.emit('chat-message', { message: input.trim() });
    stickRef.current = true;
    setInput('');
    inputRef.current?.focus();
  }, [input, socket]);

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const canSend = Boolean(input.trim()) && othersPresent;

  // The panel frame and its name come from the room page; this fills it.
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={listRef} onScroll={onListScroll} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {messages.length === 0 ? (
          <div className="flex h-full min-h-[96px] items-center justify-center text-sm text-fg-3">
            No messages yet
          </div>
        ) : (
          messages.map((msg, index) => {
            if (msg.type === 'system') {
              return (
                <p key={msg.id} className="text-center text-xs text-fg-3">
                  {msg.message} · <span className="tabular-nums">{format(new Date(msg.timestamp), 'HH:mm')}</span>
                </p>
              );
            }

            // Name the sender once per run of messages from the same seat.
            const prev = messages[index - 1];
            const showName = !msg.isOwn && (!prev || prev.type === 'system' || prev.fromSocketId !== msg.fromSocketId);
            return (
              <div key={msg.id} className={`flex animate-fade flex-col gap-1 ${msg.isOwn ? 'items-end' : 'items-start'}`}>
                {showName && (
                  <span className="flex items-center gap-1.5 px-1 text-xs text-fg-2">
                    <SeatDot seat={msg.seat} className="h-1.5 w-1.5" />
                    {seatName(msg.seat)}
                  </span>
                )}
                <p
                  className={`max-w-[85%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-sm leading-5 text-fg ${
                    msg.isOwn ? 'rounded-tr-[4px] bg-raised' : 'rounded-tl-[4px] bg-card'
                  }`}
                >
                  {msg.message}
                </p>
                <span className="px-1 text-xs tabular-nums text-fg-3">{format(new Date(msg.timestamp), 'HH:mm')}</span>
              </div>
            );
          })
        )}
      </div>

      <div className="flex-shrink-0 px-3 pb-3 pt-1">
        <div className={`field h-10 pl-3 pr-1 ${othersPresent ? '' : 'opacity-60'}`}>
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={othersPresent ? 'Message everyone' : 'Messages open when someone joins'}
            aria-label="Message"
            disabled={!othersPresent}
            maxLength={MAX_LENGTH}
            className="min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-fg-3 disabled:cursor-not-allowed"
          />
          {input.length >= SHOW_COUNTER_FROM && (
            <span className="px-2 text-xs tabular-nums text-fg-3" aria-live="polite">
              {MAX_LENGTH - input.length}
            </span>
          )}
          <button
            type="button"
            onClick={sendMessage}
            disabled={!canSend}
            aria-label="Send message"
            title="Send"
            className={`btn btn-icon ${canSend ? 'text-accent hover:bg-lift' : 'text-fg-3'}`}
          >
            <SendHorizontal size={16} strokeWidth={1.5} />
          </button>
        </div>
      </div>
    </div>
  );
}
