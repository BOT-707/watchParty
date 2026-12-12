/**
 * useFileStream: shares one media file with everyone in the room, peer-to-peer.
 *
 * Sending: the person who picks a file streams it to each other member over its own
 * WebRTC data channel. Someone who joins later gets their own stream.
 *
 * Receiving: the file is written to browser storage block by block. When the stream
 * service worker is available the player can start within seconds (it plays from a
 * /__wp_stream/... URL and seeking jumps that person's transfer to the new point);
 * otherwise the file plays once it has fully arrived.
 *
 * One file plays per room. If two people pick files at about the same time, the more
 * recent choice wins everywhere.
 *
 * `holdIncoming` pauses the file we're receiving (we're watching a lower-quality stream of
 * it instead); clearing it carries on from where it stopped.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { FileSender } from '../lib/transfer/sender';
import { FileReceiver } from '../lib/transfer/receiver';
import { openBlockStore, purgeStoredFiles } from '../lib/transfer/blockStore';
import { registerStream } from '../lib/transfer/streamServer';
import { ensureStreamWorker, keepStreamWorkerAlive } from '../lib/transfer/serviceWorker';
import { computeFileId, streamUrlFor } from '../lib/transfer/protocol';

const STALE_STORAGE_MS = 24 * 60 * 60 * 1000;
const PUBLISH_MS = 200;
const MAX_PENDING = 8;
// A transfer that hasn't connected by now probably lost its offer: start it again.
const SENDER_RETRY_MS = 8000;

export const IDLE_OUTGOING = {
  status: 'idle', fileName: '', size: 0, progress: 0, bytesPerSec: 0, error: null, viewers: 0, complete: 0, held: 0,
};
export const IDLE_INCOMING = {
  status: 'idle', fileId: null, from: null, fileName: '', size: 0, progress: 0, bytesPerSec: 0,
  ranges: [], mode: null, storage: null,
};

// Is `a` a more recent choice than `b`? Ties go to the larger file id, so every member agrees.
const isNewer = (a, b) => a.chosenAt > b.chosenAt || (a.chosenAt === b.chosenAt && a.fileId > b.fileId);

const freshOutgoing = (file = null, meta = null) => ({
  file, meta, senders: new Map(), states: new Map(), declined: new Set(),
});

/** One status for all the people we're sending to. */
const summarize = (o, peerCount) => {
  if (!o.file) return IDLE_OUTGOING;
  const base = { ...IDLE_OUTGOING, fileName: o.meta.name, size: o.meta.size };
  const states = [...o.states.values()];
  if (!states.length) return { ...base, status: peerCount ? 'connecting' : 'waiting-viewers' };
  const live = states.filter((s) => s.status !== 'declined');
  if (!live.length) return { ...base, status: 'declined' };

  const count = (status) => live.filter((s) => s.status === status).length;
  const failed = live.filter((s) => s.status === 'error');
  const complete = count('complete');
  const held = count('held');
  let status = 'complete';
  if (count('sending')) status = 'sending';
  else if (count('connecting') || count('waiting')) status = 'connecting';
  else if (held) status = 'held';
  else if (failed.length) status = 'error';

  let error = null;
  if (failed.length) {
    error = failed.length === live.length
      ? failed[0].error || 'Sending failed'
      : `Couldn't reach ${failed.length} of ${live.length} people`;
  }
  return {
    ...base,
    status,
    error,
    viewers: live.length,
    complete,
    held,
    progress: Math.floor(live.reduce((sum, s) => sum + (s.status === 'complete' ? 100 : s.progress || 0), 0) / live.length),
    bytesPerSec: live.reduce((sum, s) => sum + (s.bytesPerSec || 0), 0),
  };
};

/**
 * `socket` is passed from the start so no offer is missed while the room page catches up
 * after joining; `peers` (everyone else in the room) is empty until we have joined.
 */
export const useFileStream = ({
  socket, selfId, peers, serverNow, holdIncoming = false, onIncoming, onIncomingReady, onIncomingCancelled,
}) => {
  const [outgoing, setOutgoing] = useState(IDLE_OUTGOING);
  const [incoming, setIncoming] = useState(IDLE_INCOMING);

  const callbacks = useRef({});
  callbacks.current = { onIncoming, onIncomingReady, onIncomingCancelled, serverNow };
  const socketRef = useRef(socket);
  socketRef.current = socket;
  const peersRef = useRef(peers);
  peersRef.current = peers;
  const peersKey = peers.join(',');

  // Outgoing: the file we are sharing, a sender per person, and each one's last report.
  const out = useRef(freshOutgoing());
  // Incoming: the receiver for the room's file, offers whose file we haven't seen yet,
  // the store holding the file, and how it plays.
  const inc = useRef({
    receiver: null, pending: new Map(), meta: null, from: null,
    store: null, unregister: null, mode: null, blobFor: null, hold: false,
  });

  const emit = useCallback((event, payload) => {
    const s = socketRef.current;
    if (s && s.connected) s.emit(event, payload);
  }, []);

  // ── Outgoing status (batched: several senders each report a few times a second) ──
  const publishTimer = useRef(null);
  const publishOutgoing = useCallback(({ now = false } = {}) => {
    const run = () => {
      publishTimer.current = null;
      setOutgoing(summarize(out.current, peersRef.current.length));
    };
    if (now) {
      clearTimeout(publishTimer.current);
      run();
    } else if (!publishTimer.current) {
      publishTimer.current = setTimeout(run, PUBLISH_MS);
    }
  }, []);

  // ── Sending ─────────────────────────────────────────────────────
  const dropSender = (sender, { notify = false } = {}) => {
    clearTimeout(sender.retryTimer);
    if (notify) sender.cancel();
    else sender.closeNow();
  };

  const stopSenders = useCallback(({ notify }) => {
    const o = out.current;
    o.senders.forEach((sender) => dropSender(sender, { notify }));
    o.senders.clear();
    o.states.clear();
  }, []);

  const startRef = useRef(null);
  const startSenderTo = useCallback((peer) => {
    const o = out.current;
    const sender = new FileSender({
      file: o.file,
      meta: o.meta,
      signal: (event, payload) => emit(event, { ...payload, to: peer }),
      onUpdate: (update) => {
        if (o.senders.get(peer) !== sender) return;
        if (update.status === 'declined') o.declined.add(peer);
        o.states.set(peer, { ...o.states.get(peer), ...update });
        publishOutgoing();
      },
    });
    o.senders.set(peer, sender);
    o.states.set(peer, { status: 'connecting', progress: 0, bytesPerSec: 0, error: null });
    sender.retryTimer = setTimeout(() => {
      if (out.current !== o || o.senders.get(peer) !== sender) return;
      if (o.states.get(peer)?.status !== 'connecting') return;
      dropSender(sender);
      o.senders.delete(peer);
      o.states.delete(peer);
      if (peersRef.current.includes(peer)) startRef.current?.(peer);
    }, SENDER_RETRY_MS);
    sender.start().catch((err) => {
      console.error('Could not start sending:', err);
      if (o.senders.get(peer) !== sender) return;
      o.states.set(peer, { status: 'error', progress: 0, bytesPerSec: 0, error: "Couldn't connect to the room" });
      publishOutgoing();
    });
  }, [emit, publishOutgoing]);
  startRef.current = startSenderTo;

  /** Match the senders to the people in the room: start the missing ones, stop the departed. */
  const syncSenders = useCallback(() => {
    const o = out.current;
    if (!o.file) return;
    const want = new Set(peersRef.current);
    o.senders.forEach((sender, peer) => {
      if (want.has(peer)) return;
      dropSender(sender);
      o.senders.delete(peer);
      o.states.delete(peer);
    });
    want.forEach((peer) => {
      if (!o.senders.has(peer) && !o.declined.has(peer)) startSenderTo(peer);
    });
    publishOutgoing({ now: true });
  }, [startSenderTo, publishOutgoing]);

  // ── Receiving ───────────────────────────────────────────────────
  const releaseStore = useCallback(({ deleteData }) => {
    const i = inc.current;
    i.unregister?.();
    i.unregister = null;
    const store = i.store;
    i.store = null;
    i.blobFor = null;
    if (store) store.destroy({ keepData: !deleteData });
  }, []);

  const releaseIncoming = useCallback(({ deleteData }) => {
    const i = inc.current;
    i.receiver?.close();
    i.receiver = null;
    i.meta = null;
    i.from = null;
    releaseStore({ deleteData });
  }, [releaseStore]);

  const makeBlobUrl = useCallback(async (store) => {
    if (inc.current.blobFor === store.fileId) return;
    inc.current.blobFor = store.fileId;
    try {
      const blob = await store.toBlob();
      if (inc.current.store !== store) return;
      callbacks.current.onIncomingReady?.({ fileId: store.fileId, url: URL.createObjectURL(blob) });
    } catch (err) {
      // Replaced by another file while assembling (its blocks were deleted): nothing to report.
      if (inc.current.store !== store) return;
      console.error('Could not assemble the received file:', err);
      inc.current.blobFor = null;
      setIncoming((prev) => ({ ...prev, status: 'error' }));
    }
  }, []);

  const openStore = useCallback(async (meta) => {
    const current = inc.current.store;
    if (current && current.fileId === meta.fileId && !current.destroyed) return current;
    // A different file: drop the old one (but not the receiver asking for this store).
    if (current) releaseStore({ deleteData: true });
    await purgeStoredFiles({ keep: meta.fileId });
    const store = await openBlockStore(meta);
    const streaming = await ensureStreamWorker();
    inc.current.store = store;
    inc.current.mode = streaming ? 'stream' : 'download';
    if (streaming) {
      inc.current.unregister = registerStream(meta.fileId, {
        store,
        onNeed: (offset) => {
          const receiver = inc.current.receiver;
          if (receiver && receiver.store === store) receiver.requestFrom(offset);
        },
      });
    }
    return store;
  }, [releaseStore]);

  /**
   * An offer's file info has arrived. Keep it if it is the file we already have (a sender
   * reconnecting) or a more recent choice than ours and the one we're receiving.
   */
  const decide = useCallback((meta, receiver) => {
    const i = inc.current;
    const o = out.current;
    if (o.file && o.meta.fileId !== meta.fileId && isNewer(o.meta, meta)) return false;
    if (i.meta && i.meta.fileId !== meta.fileId && isNewer(i.meta, meta)) return false;

    if (o.file && o.meta.fileId !== meta.fileId) {
      // Someone chose after us: our file stops, theirs plays.
      stopSenders({ notify: false });
      out.current = freshOutgoing();
      publishOutgoing({ now: true });
    }
    i.pending.delete(receiver.tid);
    if (i.receiver && i.receiver !== receiver) i.receiver.close();
    i.receiver = receiver;
    i.meta = meta;
    i.from = receiver.from;
    receiver.setHold(i.hold);
    return true;
  }, [stopSenders, publishOutgoing]);

  const acceptOffer = useCallback((tid, offer, from) => {
    const i = inc.current;
    if (i.pending.size >= MAX_PENDING) {
      const [oldTid, oldest] = i.pending.entries().next().value;
      oldest.close();
      i.pending.delete(oldTid);
    }
    const receiver = new FileReceiver({
      tid,
      signal: (event, payload) => emit(event, { ...payload, to: from }),
      openStore,
      shouldAccept: (meta) => decide(meta, receiver),
      onMeta: (meta, store) => {
        if (inc.current.receiver !== receiver) return;
        const mode = inc.current.mode;
        setIncoming({
          ...IDLE_INCOMING,
          status: store.isComplete ? 'complete' : 'receiving',
          fileId: meta.fileId,
          from,
          fileName: meta.name,
          size: meta.size,
          mode,
          storage: store.storage,
          ranges: store.fractions(),
          progress: Math.floor((store.haveCount / store.totalBlocks) * 100),
        });
        callbacks.current.onIncoming?.({
          fileId: meta.fileId,
          from,
          name: meta.name,
          size: meta.size,
          mimeType: meta.mimeType,
          url: mode === 'stream' ? streamUrlFor(meta.fileId, meta.name) : null,
        });
        if (mode === 'download' && store.isComplete) makeBlobUrl(store);
      },
      onUpdate: (update) => {
        if (inc.current.receiver !== receiver) return;
        setIncoming((prev) => ({ ...prev, ...update }));
        const store = inc.current.store;
        if (update.status === 'complete' && store && inc.current.mode === 'download') makeBlobUrl(store);
      },
      onCancel: (meta) => {
        inc.current.pending.delete(tid);
        if (inc.current.receiver !== receiver) return;
        releaseIncoming({ deleteData: true });
        setIncoming(IDLE_INCOMING);
        callbacks.current.onIncomingCancelled?.({ fileId: meta ? meta.fileId : null, from });
      },
    });
    receiver.from = from;
    i.pending.set(tid, receiver);
    receiver.accept(offer).catch((err) => {
      console.error('Could not accept the incoming file:', err);
      inc.current.pending.delete(tid);
      if (inc.current.receiver === receiver) setIncoming((prev) => ({ ...prev, status: 'error' }));
    });
  }, [emit, openStore, decide, makeBlobUrl, releaseIncoming]);

  const closePending = useCallback((keep = () => false) => {
    const { pending } = inc.current;
    pending.forEach((receiver, tid) => {
      if (keep(receiver)) return;
      receiver.close();
      pending.delete(tid);
    });
  }, []);

  // ── Public actions ──────────────────────────────────────────────
  /** Share a local file with the room (now, and with anyone who joins later). */
  const sendFile = useCallback((file, mimeType) => {
    const meta = {
      fileId: computeFileId(file),
      name: file.name,
      size: file.size,
      mimeType,
      chosenAt: callbacks.current.serverNow(),
    };
    // Our file replaces whatever we were receiving.
    inc.current.receiver?.cancel();
    inc.current.receiver = null;
    releaseIncoming({ deleteData: true });
    setIncoming(IDLE_INCOMING);

    stopSenders({ notify: false });
    out.current = freshOutgoing(file, meta);
    syncSenders();
    return meta.fileId;
  }, [releaseIncoming, stopSenders, syncSenders]);

  /** Stop sharing our file and tell everyone to drop it. */
  const clearFile = useCallback(() => {
    stopSenders({ notify: true });
    out.current = freshOutgoing();
    publishOutgoing({ now: true });
  }, [stopSenders, publishOutgoing]);

  /** Stop receiving the room's file and delete what was stored. */
  const discardIncoming = useCallback(({ notify = true } = {}) => {
    if (notify) inc.current.receiver?.cancel();
    releaseIncoming({ deleteData: true });
    setIncoming(IDLE_INCOMING);
  }, [releaseIncoming]);

  // ── Effects ─────────────────────────────────────────────────────
  useEffect(() => {
    inc.current.hold = holdIncoming;
    inc.current.receiver?.setHold(holdIncoming);
  }, [holdIncoming]);

  useEffect(() => {
    purgeStoredFiles({ olderThanMs: STALE_STORAGE_MS });
    ensureStreamWorker();
    const stopKeepAlive = keepStreamWorkerAlive();
    return () => {
      stopKeepAlive();
      clearTimeout(publishTimer.current);
      stopSenders({ notify: false });
      closePending();
      // Keep stored data so a refreshed tab can resume; stale data is purged on the next visit.
      releaseIncoming({ deleteData: false });
    };
  }, [stopSenders, closePending, releaseIncoming]);

  // People came or went, or we reconnected with a new socket.
  const lastSelf = useRef(selfId);
  useEffect(() => {
    if (lastSelf.current !== selfId) {
      lastSelf.current = selfId;
      // Our old connections ran through the old socket: start them all again.
      stopSenders({ notify: false });
      out.current.declined.clear();
    }
    syncSenders();

    const present = new Set(peersRef.current);
    closePending((receiver) => present.has(receiver.from));
    const i = inc.current;
    if (i.receiver && !present.has(i.from)) {
      // The person sending the file left: keep what arrived, resume when they're back.
      i.receiver.close();
      i.receiver = null;
      setIncoming((prev) =>
        ['receiving', 'connecting'].includes(prev.status) ? { ...prev, status: 'paused', bytesPerSec: 0 } : prev
      );
    }
  }, [selfId, peersKey, stopSenders, syncSenders, closePending]);

  useEffect(() => {
    if (!socket) return undefined;
    const onOffer = ({ tid, offer, fromSocketId } = {}) => {
      if (typeof tid === 'string' && offer && fromSocketId) acceptOffer(tid, offer, fromSocketId);
    };
    const onAnswer = ({ tid, answer } = {}) => {
      out.current.senders.forEach((sender) => {
        if (sender.tid === tid) sender.handleAnswer(tid, answer).catch((err) => console.warn('File answer failed:', err));
      });
    };
    const onIce = ({ tid, candidate, role } = {}) => {
      // Candidates from someone's sender belong to one of our receivers, and vice versa.
      if (role === 'sender') {
        const i = inc.current;
        const receiver = i.pending.get(tid) || (i.receiver && i.receiver.tid === tid ? i.receiver : null);
        receiver?.handleIce(tid, candidate).catch(() => {});
        return;
      }
      out.current.senders.forEach((sender) => {
        if (sender.tid === tid) sender.handleIce(tid, candidate).catch(() => {});
      });
    };
    socket.on('file-rtc-offer', onOffer);
    socket.on('file-rtc-answer', onAnswer);
    socket.on('file-rtc-ice', onIce);
    return () => {
      socket.off('file-rtc-offer', onOffer);
      socket.off('file-rtc-answer', onAnswer);
      socket.off('file-rtc-ice', onIce);
    };
  }, [socket, acceptOffer]);

  return { outgoing, incoming, sendFile, clearFile, discardIncoming };
};
