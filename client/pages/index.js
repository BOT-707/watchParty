import { useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { ArrowRight, LoaderCircle, TriangleAlert } from 'lucide-react';
import { SERVER_URL } from '../lib/config';
import Wordmark from '../components/Wordmark';
import RoomPreview from '../components/RoomPreview';
import { displayFont } from '../lib/displayFont';

const ROOM_CODE_RE = /^\d{5}$/;

// Fetch JSON from the room API; throws an Error carrying the server's message.
const api = async (path, options) => {
  let res;
  try {
    res = await fetch(`${SERVER_URL}/api/rooms${path}`, options);
  } catch {
    throw new Error("Can't reach the server, is it running?");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) throw new Error(data.message || `Request failed (${res.status})`);
  return data;
};

// Accept "12345" or a pasted room link such as https://example.com/room/12345.
const extractCode = (value) => {
  const fromLink = value.match(/room\/(\d{5})/);
  if (fromLink) return fromLink[1];
  return value.replace(/\D/g, '').slice(0, 5);
};

export default function Home() {
  const router = useRouter();
  const [roomCode, setRoomCode] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [isJoining, setIsJoining] = useState(false);
  const [error, setError] = useState('');

  const createRoom = async () => {
    setError('');
    setIsCreating(true);
    try {
      const { code } = await api('/create', { method: 'POST' });
      router.push(`/room/${code}`);
    } catch (err) {
      setError(err.message || "Couldn't create a room");
      setIsCreating(false);
    }
  };

  const joinRoom = async (e) => {
    if (e) e.preventDefault();
    const code = roomCode.trim();
    if (!ROOM_CODE_RE.test(code)) {
      setError('Room codes are 5 digits');
      return;
    }
    setError('');
    setIsJoining(true);
    try {
      const { room } = await api(`/check/${code}`);
      if (room && room.isFull) {
        setError('That room is full');
        setIsJoining(false);
        return;
      }
      router.push(`/room/${code}`);
    } catch (err) {
      setError(err.message || 'Room not found, check the code');
      setIsJoining(false);
    }
  };

  const updateCode = (value) => {
    setError('');
    setRoomCode(extractCode(value));
  };

  return (
    <>
      <Head>
        <title>WatchTogether · Watch your own files together</title>
      </Head>

      <div className={`${displayFont.variable} theme-warm min-app-h flex flex-col bg-page text-fg`}>
        <header className="mx-auto flex h-14 w-full max-w-[1200px] flex-shrink-0 items-center px-5 sm:h-16 sm:px-8 2xl:max-w-[1280px] short:h-12">
          <Wordmark />
        </header>

        <main className="flex flex-1 items-center">
          <div className="mx-auto grid w-full max-w-[1200px] grid-cols-1 items-center gap-10 px-5 pb-12 pt-4 sm:px-8 sm:pt-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-16 lg:pb-16 2xl:max-w-[1280px] short:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] short:gap-8 short:pb-8 short:pt-0">
            <section className="animate-rise">
              <h1 className="max-w-[12ch] font-display text-[40px] font-medium leading-[1.05] tracking-[-0.02em] sm:text-[52px] xl:text-[56px] 2xl:text-[64px] short:text-[34px]">
                Play a film from your computer on theirs
              </h1>
              <p className="mt-4 max-w-[30rem] text-base leading-7 text-fg-2 [text-wrap:pretty] sm:mt-5 sm:text-lg short:mt-3 short:text-sm short:leading-6">
                Pick a video file and share the code. It plays on everyone&apos;s screen while it&apos;s still
                arriving, in sync, with chat and a group call.
              </p>

              <div className="mt-8 flex flex-col gap-3 sm:flex-row short:mt-5 short:flex-col">
                <button
                  type="button"
                  onClick={createRoom}
                  disabled={isCreating}
                  className="btn btn-lg btn-primary w-full sm:w-auto short:w-full"
                >
                  {isCreating && <LoaderCircle size={18} strokeWidth={1.5} className="animate-spin" />}
                  {isCreating ? 'Creating room' : 'Create a room'}
                </button>

                <form onSubmit={joinRoom} className="field h-11 w-full pl-4 pr-1 sm:w-64 short:w-full">
                  <label htmlFor="room-code" className="sr-only">Room code</label>
                  <input
                    id="room-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    pattern="[0-9]{5}"
                    value={roomCode}
                    onChange={(e) => updateCode(e.target.value)}
                    onPaste={(e) => {
                      e.preventDefault();
                      updateCode(e.clipboardData.getData('text'));
                    }}
                    placeholder="Room code"
                    className="min-w-0 flex-1 bg-transparent text-[15px] tabular-nums tracking-[0.12em] text-fg placeholder:tracking-normal placeholder:text-fg-3"
                  />
                  <button
                    type="submit"
                    disabled={isJoining || !ROOM_CODE_RE.test(roomCode)}
                    className="btn btn-sm btn-ghost text-fg"
                  >
                    {isJoining ? <LoaderCircle size={16} strokeWidth={1.5} className="animate-spin" /> : null}
                    Join
                    {!isJoining && <ArrowRight size={16} strokeWidth={1.5} />}
                  </button>
                </form>
              </div>

              <div className="mt-3 min-h-[20px]" aria-live="polite">
                {error && (
                  <p role="alert" className="flex items-center gap-2 text-sm text-negative">
                    <TriangleAlert size={16} strokeWidth={1.5} className="flex-shrink-0" />
                    {error}
                  </p>
                )}
              </div>

              <p className="mt-2 text-sm text-fg-3 [text-wrap:balance]">
                Up to six people · No account · Files go straight from you to them
              </p>
            </section>

            <div className="animate-rise [animation-delay:60ms] lg:justify-self-end">
              <RoomPreview />
            </div>
          </div>
        </main>
      </div>
    </>
  );
}
