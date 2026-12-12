import { useRef, useState } from 'react';
import { FileAudio, FileVideo, TriangleAlert, Upload, X } from 'lucide-react';
import { MAX_FILE_SIZE } from '../lib/transfer/protocol';

// Browsers decide playback by codec, not extension. These labels help them pick a decoder:
// MKV usually holds the same codecs as WebM, and MOV the same as MP4. AVI is not listed
// because no browser can play it.
const MIME_BY_EXTENSION = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4',
  webm: 'video/webm', mkv: 'video/webm',
  ogv: 'video/ogg', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', aac: 'audio/aac', m4a: 'audio/mp4',
};

const SUPPORTED_EXTENSIONS = Object.keys(MIME_BY_EXTENSION).map((ext) => `.${ext}`);

const extensionOf = (name) => (name.includes('.') ? name.split('.').pop().toLowerCase() : '');

export const resolveMimeType = (file) => MIME_BY_EXTENSION[extensionOf(file.name)] || file.type || 'video/mp4';

export const formatFileSize = (bytes) => {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
};

const browserMightPlay = (mimeType) => {
  try {
    const el = document.createElement(mimeType.startsWith('audio') ? 'audio' : 'video');
    return el.canPlayType(mimeType) !== '';
  } catch {
    return true;
  }
};

const formatSpeed = (bytesPerSec) => (bytesPerSec > 0 ? `${formatFileSize(bytesPerSec)}/s` : '');

/**
 * Pick or drop a local media file. Controlled by the room page.
 * - variant "stage": fills the empty player, before anything plays.
 * - variant "row": one line under the player for the file that's playing (`localFile` yours,
 *   `remoteFile` someone else's) and its transfer (`transfer`, from transferView).
 */
export default function MediaUpload({
  variant = 'stage', localFile, remoteFile, senderName = 'someone', transfer = null,
  onFileSelected, onClear, onCancelTransfer, othersPresent, narrow = false, className = '',
}) {
  const fileInputRef = useRef(null);
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');

  const processFile = (file) => {
    setError('');
    setWarning('');
    const ext = extensionOf(file.name);
    if (ext === 'avi' || file.type === 'video/x-msvideo') {
      setError("Browsers can't play AVI files. Convert it to MP4 or WebM first.");
      return;
    }
    if (!MIME_BY_EXTENSION[ext] && !/^(video|audio)\//.test(file.type)) {
      setError(`Unsupported format. Try ${SUPPORTED_EXTENSIONS.join(', ')}`);
      return;
    }
    if (file.size === 0) {
      setError('That file is empty');
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      setError('That file is over the 8 GB limit');
      return;
    }
    const mimeType = resolveMimeType(file);
    if (!browserMightPlay(mimeType)) {
      setWarning("Your browser may not play this format. If it doesn't start, try MP4 (H.264 and AAC).");
    }
    onFileSelected(file, mimeType);
  };

  const openPicker = () => fileInputRef.current?.click();

  const dropHandlers = {
    onDrop: (e) => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) processFile(file);
    },
    onDragOver: (e) => {
      e.preventDefault();
      setIsDragging(true);
    },
    onDragLeave: () => setIsDragging(false),
  };

  const input = (
    <input
      ref={fileInputRef}
      type="file"
      accept={[...SUPPORTED_EXTENSIONS, 'video/*', 'audio/*'].join(',')}
      onChange={(e) => {
        const file = e.target.files && e.target.files[0];
        if (file) processFile(file);
        e.target.value = '';
      }}
      className="hidden"
    />
  );

  const note = (error || warning) && (
    <p role={error ? 'alert' : 'status'} className={`flex items-start gap-2 text-left text-sm ${error ? 'text-negative' : 'text-fg-2'}`}>
      <TriangleAlert size={16} strokeWidth={1.5} className="mt-0.5 flex-shrink-0" />
      {error || warning}
    </p>
  );

  if (variant === 'row') {
    const file = localFile || remoteFile;
    if (!file && !transfer) return null;
    const isLocal = Boolean(localFile);
    const Icon = file && file.type && file.type.startsWith('audio') ? FileAudio : FileVideo;
    const speed = transfer && transfer.bar ? formatSpeed(transfer.bytesPerSec) : '';
    const meta = [
      file ? formatFileSize(file.size) : null,
      file ? (isLocal ? 'your file' : `from ${senderName}`) : null,
    ].filter(Boolean).join(' · ');
    const progress = transfer ? Math.min(100, Math.max(0, transfer.progress || 0)) : 0;

    return (
      <div {...dropHandlers} className={`relative transition-colors ${isDragging ? 'bg-accent/5' : ''} ${className}`}>
        <div className="flex min-h-[56px] items-center gap-3 py-2">
          <Icon size={18} strokeWidth={1.5} className="flex-shrink-0 text-fg-3" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm text-fg">{file ? file.name : `A file from ${senderName}`}</p>
            {/* The transfer comes first: it's what changes. Size and sender give way on narrow screens. */}
            <p className="truncate text-xs tabular-nums text-fg-3">
              {transfer && (
                <span className={transfer.tone === 'error' ? 'text-negative' : 'text-fg-2'}>
                  {transfer.label}
                  {transfer.bar && ` ${progress}%`}
                  {speed && ` · ${speed}`}
                  {transfer.storage === 'memory' && ' · in memory, low disk space'}
                </span>
              )}
              {meta && transfer && ' · '}
              {meta}
            </p>
          </div>
          <div className="flex flex-shrink-0 items-center gap-1">
            {file && (isLocal ? (
              <button type="button" onClick={openPicker} className="btn btn-sm btn-ghost">Change</button>
            ) : (
              <button type="button" onClick={openPicker} className="btn btn-sm btn-ghost">
                {narrow ? 'Use my file' : (
                  <>
                    <span className="sm:hidden">Use my file</span>
                    <span className="hidden sm:inline">Play my own file</span>
                  </>
                )}
              </button>
            ))}
            {isLocal ? (
              <button
                type="button"
                onClick={onClear}
                className="btn btn-icon btn-ghost hover:text-negative"
                title="Stop sharing and remove this file"
                aria-label="Remove media"
              >
                <X size={16} strokeWidth={1.5} />
              </button>
            ) : transfer && transfer.cancellable && onCancelTransfer ? (
              <button
                type="button"
                onClick={onCancelTransfer}
                className="btn btn-icon btn-ghost hover:text-negative"
                title="Stop receiving this file"
                aria-label="Cancel transfer"
              >
                <X size={16} strokeWidth={1.5} />
              </button>
            ) : null}
          </div>
          {input}
        </div>
        {transfer && transfer.bar && (
          <div className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden rounded-full bg-raised" aria-hidden="true">
            <div
              className={`h-full w-full origin-left transition-transform duration-300 ${transfer.idle ? 'bg-fg-3' : 'bg-accent'}`}
              style={{ transform: `scaleX(${progress / 100})` }}
            />
          </div>
        )}
        {note && <div className="pb-3">{note}</div>}
      </div>
    );
  }

  return (
    // The whole stage is a drop target and opens the picker; the button inside is the keyboard path.
    <div
      {...dropHandlers}
      onClick={openPicker}
      className={`flex h-full w-full cursor-pointer flex-col items-center justify-center rounded-[inherit] border px-6 py-4 text-center transition-colors ${
        isDragging ? 'border-dashed border-accent/60 bg-accent/5' : 'border-transparent bg-sunk/70 hover:bg-sunk'
      } ${className}`}
    >
      <p className="text-base font-medium text-fg">{isDragging ? 'Drop to play it' : 'Pick something to watch'}</p>
      <p className="mt-1 max-w-xs text-sm text-fg-2">
        {othersPresent
          ? "It starts on everyone's screen while it's still arriving"
          : 'Everyone who joins gets it straight from you'}
      </p>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          openPicker();
        }}
        className="btn btn-md btn-primary mt-4"
      >
        <Upload size={16} strokeWidth={1.5} />
        Choose a video
      </button>
      <p className="mt-3 text-xs text-fg-3">MP4, WebM, MKV, MOV or audio · up to 8 GB</p>
      {note && <div className="mt-3 max-w-sm">{note}</div>}
      {input}
    </div>
  );
}
