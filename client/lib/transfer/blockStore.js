/**
 * Where the receiver keeps the file while it arrives.
 *
 * Blocks are written to IndexedDB (browser disk storage), so a multi-GB movie doesn't
 * have to fit in RAM, and a refreshed tab can pick up where it left off. If IndexedDB
 * is unavailable or full, the remaining blocks are kept in memory instead.
 */

import { blockCount, blockLength, rangesAsFractions } from './protocol';

const DB_NAME = 'watchparty-stream';
const DB_VERSION = 1;
const FILES = 'files';
const BLOCKS = 'blocks';
const SAFETY_MARGIN = 64 * 1024 * 1024;
const READ_CACHE_BLOCKS = 8;

let dbPromise = null;

const openDb = () => {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES, { keyPath: 'fileId' });
      if (!db.objectStoreNames.contains(BLOCKS)) db.createObjectStore(BLOCKS);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'));
  }).catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
};

const requestResult = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const transactionDone = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });

const blockKeyRange = (fileId) => IDBKeyRange.bound([fileId, 0], [fileId, Number.MAX_SAFE_INTEGER]);

const deleteFileData = async (db, fileId) => {
  const tx = db.transaction([FILES, BLOCKS], 'readwrite');
  tx.objectStore(BLOCKS).delete(blockKeyRange(fileId));
  tx.objectStore(FILES).delete(fileId);
  await transactionDone(tx);
};

/**
 * Deletes stored files. `keep` is spared; with `olderThanMs`, only files untouched
 * for that long are removed.
 */
export const purgeStoredFiles = async ({ keep = null, olderThanMs = null } = {}) => {
  try {
    const db = await openDb();
    const files = await requestResult(db.transaction(FILES).objectStore(FILES).getAll());
    const now = Date.now();
    for (const file of files) {
      if (file.fileId === keep) continue;
      if (olderThanMs !== null && now - (file.updatedAt || 0) < olderThanMs) continue;
      await deleteFileData(db, file.fileId);
    }
  } catch {
    // Storage unavailable: nothing to clean up.
  }
};

const openDiskBackend = async (meta, totalBlocks) => {
  const db = await openDb();
  const { fileId } = meta;

  const existing = await requestResult(db.transaction(FILES).objectStore(FILES).get(fileId));
  let indexes = [];
  if (existing && existing.size === meta.size && existing.blockSize === meta.blockSize) {
    const keys = await requestResult(
      db.transaction(BLOCKS).objectStore(BLOCKS).getAllKeys(blockKeyRange(fileId))
    );
    indexes = keys
      .map((key) => (Array.isArray(key) ? key[1] : -1))
      .filter((i) => Number.isInteger(i) && i >= 0 && i < totalBlocks);
  } else if (existing) {
    await deleteFileData(db, fileId);
  }

  if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.estimate) {
    const { quota, usage } = await navigator.storage.estimate();
    const needed = meta.size - indexes.length * meta.blockSize + SAFETY_MARGIN;
    if (Number.isFinite(quota) && Number.isFinite(usage) && quota - usage < needed) {
      throw new Error('Not enough browser storage for this file');
    }
  }

  const tx = db.transaction(FILES, 'readwrite');
  tx.objectStore(FILES).put({
    fileId,
    name: meta.name,
    size: meta.size,
    mimeType: meta.mimeType,
    blockSize: meta.blockSize,
    updatedAt: Date.now(),
  });
  await transactionDone(tx);

  return {
    indexes,
    async put(index, bytes) {
      const t = db.transaction(BLOCKS, 'readwrite');
      t.objectStore(BLOCKS).put(new Blob([bytes]), [fileId, index]);
      await transactionDone(t);
    },
    getBlob(index) {
      return requestResult(db.transaction(BLOCKS).objectStore(BLOCKS).get([fileId, index]));
    },
    destroy() {
      return deleteFileData(db, fileId);
    },
  };
};

const abortError = () => {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
};

export class BlockStore {
  constructor(meta, disk) {
    this.fileId = meta.fileId;
    this.name = meta.name;
    this.size = meta.size;
    this.mimeType = meta.mimeType;
    this.blockSize = meta.blockSize;
    this.totalBlocks = blockCount(meta.size, meta.blockSize);
    this.have = new Uint8Array(this.totalBlocks);
    this.haveCount = 0;
    this.disk = disk;
    this.diskFailed = !disk;
    this.memory = new Map();
    this.cache = new Map();
    this.waiters = new Map();
    this.destroyed = false;
    (disk ? disk.indexes : []).forEach((i) => {
      if (!this.have[i]) {
        this.have[i] = 1;
        this.haveCount += 1;
      }
    });
  }

  get storage() {
    return this.disk && !this.diskFailed ? 'disk' : 'memory';
  }

  get isComplete() {
    return this.haveCount === this.totalBlocks;
  }

  has(index) {
    return this.have[index] === 1;
  }

  blockLength(index) {
    return blockLength(index, this.size, this.blockSize);
  }

  fractions() {
    return rangesAsFractions(this.have, this.size, this.blockSize);
  }

  async put(index, bytes) {
    if (this.destroyed || this.has(index)) return;
    if (bytes.length !== this.blockLength(index)) throw new Error(`Block ${index} has the wrong length`);
    let onDisk = false;
    if (this.disk && !this.diskFailed) {
      try {
        await this.disk.put(index, bytes);
        onDisk = true;
      } catch (err) {
        // Usually QuotaExceededError. Keep going in memory rather than failing the transfer.
        console.warn('Browser storage failed; keeping the rest of the file in memory.', err && err.name);
        this.diskFailed = true;
      }
    }
    if (this.destroyed || this.has(index)) return;
    if (!onDisk) this.memory.set(index, bytes);
    this.have[index] = 1;
    this.haveCount += 1;
    const waiting = this.waiters.get(index);
    if (waiting) {
      this.waiters.delete(index);
      waiting.forEach((w) => w.resolve());
    }
  }

  async read(index) {
    if (!this.has(index)) throw new Error(`Block ${index} has not arrived`);
    const inMemory = this.memory.get(index);
    if (inMemory) return inMemory;
    const cached = this.cache.get(index);
    if (cached) {
      this.cache.delete(index);
      this.cache.set(index, cached);
      return cached;
    }
    const blob = await this.disk.getBlob(index);
    if (!blob) throw new Error(`Block ${index} is missing from storage`);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    this.cache.set(index, bytes);
    while (this.cache.size > READ_CACHE_BLOCKS) this.cache.delete(this.cache.keys().next().value);
    return bytes;
  }

  /** Resolves when the block has arrived; rejects with AbortError if aborted or destroyed. */
  waitFor(index, signal) {
    if (this.has(index)) return Promise.resolve();
    if (this.destroyed) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      let set = this.waiters.get(index);
      if (!set) {
        set = new Set();
        this.waiters.set(index, set);
      }
      const waiter = {
        resolve: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      };
      function onAbort() {
        set.delete(waiter);
        reject(abortError());
      }
      set.add(waiter);
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  /** The whole file as one Blob (disk-backed parts are not copied into memory). */
  async toBlob() {
    const parts = [];
    for (let i = 0; i < this.totalBlocks; i += 1) {
      const inMemory = this.memory.get(i);
      if (inMemory) parts.push(inMemory);
      else {
        const blob = await this.disk.getBlob(i);
        if (!blob) throw new Error(`Block ${i} is missing from storage`);
        parts.push(blob);
      }
    }
    return new Blob(parts, { type: this.mimeType });
  }

  async destroy({ keepData = false } = {}) {
    if (this.destroyed) return;
    this.destroyed = true;
    this.waiters.forEach((set) => set.forEach((w) => w.reject(abortError())));
    this.waiters.clear();
    this.memory.clear();
    this.cache.clear();
    if (!keepData && this.disk) {
      try {
        await this.disk.destroy();
      } catch {
        // Already gone.
      }
    }
  }
}

export const openBlockStore = async (meta) => {
  const totalBlocks = blockCount(meta.size, meta.blockSize);
  let disk = null;
  try {
    disk = await openDiskBackend(meta, totalBlocks);
  } catch (err) {
    console.warn('Keeping the received file in memory:', err && err.message);
  }
  return new BlockStore(meta, disk);
};
