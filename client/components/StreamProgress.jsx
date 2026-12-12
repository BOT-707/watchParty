// How the file transfer for what's on screen is described in the file bar: a short label,
// whether it has a progress bar, and whether it can be cancelled.

const people = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;

// `hosting`: how many people watch a lower-quality stream of our file instead of the file.
const outgoingView = (o, hosting) => {
  const lower = hosting ? ` · ${hosting} on a lower quality` : '';
  const fileViewers = Math.max(0, o.viewers - (o.held || 0));
  switch (o.status) {
    case 'connecting':
    case 'waiting':
      return { label: 'Connecting', cancellable: true };
    case 'sending':
      return {
        label: o.complete
          ? `Sending · ${o.complete} of ${fileViewers} have it all${lower}`
          : `Sending to ${people(fileViewers)}${lower}`,
        bar: true,
        cancellable: true,
      };
    case 'held':
      return { label: `Streaming to ${people(hosting || o.held)}` };
    case 'complete':
      return { label: `${o.viewers > 1 ? 'Everyone has the whole file' : 'They have the whole file'}${lower}` };
    case 'waiting-viewers':
      return { label: 'Sends as soon as someone joins' };
    case 'declined':
      return { label: 'No one is receiving it' };
    case 'error':
      return { label: o.error || 'Sending failed', tone: 'error' };
    default:
      return null;
  }
};

const incomingView = (i, sender) => {
  switch (i.status) {
    case 'connecting':
      return { label: `Connecting to ${sender}`, cancellable: true };
    case 'receiving':
      return { label: i.mode === 'stream' ? 'Receiving' : 'Receiving, plays once complete', bar: true, cancellable: true };
    case 'paused':
      return { label: `Paused until ${sender} is back`, bar: true, idle: true, cancellable: true };
    case 'complete':
      return { label: 'Whole file received' };
    case 'error':
      return { label: `Receiving failed, ask ${sender} to choose it again`, tone: 'error' };
    default:
      return null;
  }
};

/**
 * The transfer to describe for what's on screen, or null. Your own transfer wins when
 * both are given; the room page only passes the one that belongs to the file playing.
 * `live` ({ status, quality }) is the lower-quality stream you watch instead of the file.
 */
export const transferView = ({ outgoing, incoming, senderName = 'them', hosting = 0, live = null }) => {
  if (live && live.status === 'live') return { label: `Streaming at ${live.quality}`, direction: 'in' };
  const out = outgoing ? outgoingView(outgoing, hosting) : null;
  if (out) {
    return { ...out, direction: 'out', progress: outgoing.progress, bytesPerSec: outgoing.bytesPerSec, storage: null };
  }
  let inc = incoming ? incomingView(incoming, senderName) : null;
  if (inc && live && live.status === 'connecting') inc = { ...inc, label: `Switching to ${live.quality}` };
  if (inc) {
    return { ...inc, direction: 'in', progress: incoming.progress, bytesPerSec: incoming.bytesPerSec, storage: incoming.storage };
  }
  return null;
};
