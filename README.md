# 🎬 WatchTogether — Synchronized Watch Party App

A real-time watch party for up to six people, built with **Next.js**, **Node.js/Express**, **Socket.io**, **WebRTC** and (optionally) **MongoDB**. One person picks a video or audio file; it streams straight to everyone else, peer-to-peer, and all the players stay in sync. Includes a group video/voice call and text chat.

Live demo: https://watch-party-mocha.vercel.app/

---

## ✨ Features

| Category | Feature |
|---|---|
| **Rooms** | Create or join a room with a 5-digit code. 2 to 6 people per room (`MAX_ROOM_SIZE`), each with a numbered seat |
| **File sharing** | Your file streams to each person in the room peer-to-peer. They can start watching after a few seconds, while the rest keeps arriving. Someone who joins later gets it too |
| **Seeking** | Jump anywhere, even ahead of what has arrived: the transfer moves to that point. The seek bar shows which parts have been received |
| **Resume** | A refresh or a dropped connection picks up where the transfer left off |
| **Quality** | Each viewer can watch at Original (the file itself), 1080p, 720p or 480p. The lower ones are a live stream from the sharer's player, so a slow connection or a weak phone only gets what it asked for |
| **Sync** | Anyone can play, pause, seek, stop or change speed, and everyone follows, with latency compensation and drift correction. If anyone buffers, the rest wait |
| **Chat** | Group text chat with seat labels, timestamps and an unread badge |
| **Calls** | Group video or voice call (everyone connects to everyone), join and leave any time, video quality adapts to the number of people, mute, camera off, device choice |
| **Player** | Custom player: seek bar, volume, speed, fullscreen, keyboard shortcuts |
| **Phones** | Layout adapts to small screens |
| **Safety** | Server-side room membership, input validation, rate limits, idle disconnect |

Supported formats depend on the browser: MP4 (H.264/AAC), WebM, MOV and MKV usually play in Chrome and Edge, as do MP3, WAV, FLAC, AAC and OGG. AVI isn't supported by any browser.

---

## 🗂 Folder Structure

```
watchParty/
├── client/                         # Next.js frontend
│   ├── components/
│   │   ├── VideoPlayer.jsx         # Player, seek bar with received ranges, overlays
│   │   ├── ChatPanel.jsx           # Text chat
│   │   ├── VideoCallPanel.jsx      # Group call: one tile per person
│   │   ├── MediaUpload.jsx         # File picker with drag & drop and format checks
│   │   ├── StreamProgress.jsx      # Sending/receiving progress
│   │   ├── UserStatus.jsx          # People panel: seats, buffering, who is on the call
│   │   └── Seats.jsx, SeatDot.jsx  # Seat icons and per-seat color dots
│   ├── hooks/
│   │   ├── useSocket.js            # Socket.io connection, latency, server clock offset
│   │   ├── usePlaybackSync.js      # Playback sync
│   │   ├── useFileStream.js        # Sends/receives the media file
│   │   ├── useWebRTC.js            # Group call (mesh)
│   │   └── useActivityHeartbeat.js # Keeps active users from being idle-kicked
│   ├── lib/
│   │   ├── config.js               # Server URL, ICE (STUN/TURN) servers
│   │   ├── ids.js
│   │   ├── seats.js                # Room size, seat names and colors
│   │   └── transfer/               # File transfer: protocol, sender, receiver,
│   │                               # block storage (IndexedDB), stream server
│   ├── public/
│   │   ├── stream-sw.js            # Service worker that serves partial files to the player
│   │   └── favicon.svg
│   ├── pages/                      # index.js (home), room/[code].js, 404.js
│   └── styles/globals.css
├── server/                         # Node.js + Express + Socket.io backend
│   ├── index.js                    # Entry point: storage, startup, graceful shutdown
│   ├── app.js                      # Express app + Socket.io setup
│   ├── config.js                   # Settings from environment variables
│   ├── controllers/roomController.js
│   ├── routes/roomRoutes.js
│   ├── socket/socketHandler.js     # All Socket.io events
│   ├── store/                      # Room storage (memory or MongoDB) and presence
│   ├── models/Room.js              # Mongoose schema
│   ├── lib/                        # Validation, rate limiting, client IP
│   └── test/                       # node:test suites
├── .github/workflows/ci.yml        # Tests, lint and build on every push and PR
└── README.md
```

---

## ⚡ Prerequisites

- **Node.js** 18+ (20 LTS recommended)
- **npm** 9+
- **MongoDB** 6+ (optional: without it, rooms are kept in memory)

---

## 🚀 Quick Start (Local Development)

### 1. Install dependencies

```bash
npm run install:all

# Or manually:
npm install
cd server && npm install
cd ../client && npm install
```

### 2. Configure environment variables

Copy the examples and adjust as needed:

```bash
cp server/.env.example server/.env
cp client/.env.local.example client/.env.local
```

**Server** (`server/.env`)

| Variable | Default | Description |
|---|---|---|
| `PORT` | `5000` | HTTP port |
| `CLIENT_URL` | `http://localhost:3000` | Allowed browser origin(s), comma-separated |
| `MONGO_URI` | *(empty)* | MongoDB connection string. Empty means rooms are kept in memory |
| `TRUST_PROXY` | `0` | Number of reverse proxies in front of the server (Nginx, Railway, Render: `1`). Needed for per-IP rate limits behind a proxy |
| `IDLE_TIMEOUT_MINUTES` | `30` | Disconnect users with no activity for this long (a warning comes 2 minutes before). Playing media, being in a call, or using the page counts as activity |
| `ROOM_EMPTY_TTL_MINUTES` | `360` | Delete rooms that have been empty this long |
| `MAX_ROOM_SIZE` | `6` | People per room, 2 to 6. Calls connect everyone to everyone, so 6 is the most |
| `NODE_ENV` | | `production` in production |

**Client** (`client/.env.local`). These are built into the app, so rebuild after changing them.

| Variable | Description |
|---|---|
| `NEXT_PUBLIC_SERVER_URL` | Backend URL, default `http://localhost:5000` |
| `NEXT_PUBLIC_TURN_URL` | Optional TURN server URL(s), comma-separated |
| `NEXT_PUBLIC_TURN_USERNAME` | TURN username |
| `NEXT_PUBLIC_TURN_CREDENTIAL` | TURN credential |

### 3. Start the development servers

```bash
npm run dev            # both, with concurrently

# Or separately:
cd server && npm run dev
cd client && npm run dev
```

### 4. Open the app

- Frontend: http://localhost:3000
- Backend API: http://localhost:5000
- Health check: http://localhost:5000/health

Progressive playback uses a service worker, which browsers only allow on `https://` pages or `localhost`. Over plain `http://` on a LAN address, the app falls back to playing the file once it has fully arrived.

---

## 🧪 Tests and Checks

```bash
cd server && npm test        # node:test: socket events, HTTP API, validation, rate limits
cd client && npm run lint    # ESLint (next/core-web-vitals)
cd client && npm run build   # production build
```

GitHub Actions runs all three on every push to `main` and on pull requests (`.github/workflows/ci.yml`).

---

## 🔄 How It Works

### Rooms
1. Someone clicks **Create a room**. The server makes a random 5-digit code.
2. Others enter the code, or open `/room/<code>`. The room must already exist.
3. Each person gets the lowest free seat, from 1 up to `MAX_ROOM_SIZE` (6 by default). Once every seat is taken, the next person is turned away; when someone leaves, their seat is free again.
4. A tab that reconnects or refreshes gets its own seat back (it keeps a per-tab id in `sessionStorage`), so it isn't told the room is full.
5. Rooms survive while empty, so people can rejoin, and are deleted after `ROOM_EMPTY_TTL_MINUTES`.

### File sharing
- The file goes **directly from the person who picked it to each other person**, over one WebRTC data channel per person. It never passes through the server, which only relays the connection setup. Someone who joins later gets their own channel.
- The receiver stores it block by block (1 MB blocks) in IndexedDB, or in memory if disk space is short.
- **Progressive playback:** the player loads the file from a `/__wp_stream/...` URL. A service worker (`public/stream-sw.js`) answers the player's byte-range requests from the stored blocks. Playback can start once the beginning (and, for MP4 files with the index at the end, the last few MB) has arrived.
- **Seeking ahead:** when the player asks for a part that hasn't arrived, the receiver asks the sender to continue from there (each person's channel moves on its own). The light segments on the seek bar show what has been received.
- **Resume:** blocks are kept per file (identified by name, size and modification time), so a refresh or reconnect only fetches what's missing. Stored files are cleaned up when a different file is shared and after 24 hours.
- **Fallback:** if the service worker isn't available, the file plays once it has fully arrived. To force this mode, add `?nostream` to the room URL or set `localStorage['wp-disable-stream'] = '1'`.
- One file plays per room. A new pick replaces it for everyone; if two people pick at the same moment, the later choice wins everywhere.
- How fast everyone can start depends on the sender's upload speed, which is shared between the viewers: playback runs smoothly when the upload is faster than the video's bitrate times the number of viewers. Otherwise it pauses to buffer now and then, and everyone waits. With five viewers, a 4 Mbps video needs about 20 Mbps of upload; letting more of it arrive before pressing play helps.

### Lower qualities
- Each viewer picks a quality in the player, next to the speed: **Original** (the default: the file itself, as above), or **1080p**, **720p** or **480p**. Only qualities smaller than the film are offered, so a 720p film offers 480p. The choice is remembered in that browser.
- A lower quality is a **live stream of the sharer's player**: their browser captures the playing video (`captureStream`), scales it down and encodes it for that viewer, one WebRTC stream per viewer (1080p up to 6 Mbps, 720p up to 3 Mbps, 480p up to 1.2 Mbps, stereo sound). Switching between lower qualities rescales the same stream; switching back to Original goes back to the file.
- While someone watches a lower quality, their file transfer waits, so their connection carries only the stream. It continues when they go back to Original.
- Viewers on a lower quality can't buffer ahead; their play, pause, seek, stop and speed act on the room like everyone else's, and their clock follows the sharer's film.
- **Browsers:** the person sharing needs Chrome or Edge (Firefox and Safari can't stream a playing video this way). If they can't, viewers are told and go back to Original. Any browser can watch.
- Every lower-quality viewer adds one video encode on the sharer's computer. Two or three are comfortable on a typical laptop; with more, the stream's frame rate drops before its size does.

### Playback sync
- Anyone's play, pause, seek, stop and speed changes are sent to everyone else with a timestamp. Everyone uses the **server's clock**, estimated from ping round trips, so a wrong clock on any computer doesn't skew the latency compensation.
- While playing, each player sends a heartbeat every 4 seconds. Everyone follows the lowest-seated person who is playing: drift of more than 1 second is corrected, and a player that is paused for no reason of its own rejoins.
- If anyone stalls to buffer for more than about 0.7 seconds, everyone else pauses, and all resume together once everyone has caught up.
- When someone loads media, they ask for the current position; the first answer for the same file is applied.
- If the browser blocks playback with sound until a click, the player shows a prompt.

### Calls
- WebRTC with Google STUN servers, plus an optional TURN server (`NEXT_PUBLIC_TURN_*`). Without TURN, calls and file sharing can fail between some networks.
- A group call: anyone can start one, with video or voice only, and the others get an invite to join. People join and leave whenever they like.
- Everyone in the call connects directly to everyone else (a mesh). For each pair, whoever joined later makes the offer. Each person's outgoing video steps down as the call grows: full size at 1.5 Mbps with one other person, 900 kbps at two thirds of the size with two, 450 kbps at half the size with three or more.
- Someone alone in a call for a minute is hung up, so the camera doesn't stay on for nothing. A dropped connection rejoins the call automatically when it comes back.
- Mute, camera off, and switching camera or microphone during a call.

---

## 📡 HTTP API

| Method | Endpoint | Response |
|---|---|---|
| `GET` | `/health` | `{ status, storage, ... }` |
| `POST` | `/api/rooms/create` | `201 { success, code }`. `429` if rate-limited (15 per 15 min per IP) |
| `GET` | `/api/rooms/check/:code` | `{ success, room: { code, userCount, maxUsers, isFull, createdAt } }`. `400` invalid code, `404` unknown room, `429` after too many failed lookups |
| `GET` | `/api/rooms/:code` | Same as `check` |

---

## 🔌 Socket.io Events

Events are only accepted from members of a room and only delivered inside that room: to everyone else in it, or, for events with a `to` field, only to that member. Call signaling only passes between two people who are both in the call. Payloads are validated; invalid fields are dropped. Relayed events include `fromSocketId`.

### Client → Server
| Event | Payload | Description |
|---|---|---|
| `join-room` | `{ roomCode, clientId }` | Join (or rejoin) a room |
| `leave-room` | — | Leave the room |
| `playback-play` / `playback-pause` | `{ currentTime, sentAt }` | Play / pause |
| `playback-seek` | `{ currentTime, sentAt, playing }` | Seek |
| `playback-stop` | — | Stop |
| `playback-speed` | `{ speed }` | Speed (0.25–4) |
| `playback-heartbeat` | `{ currentTime, playing, rate, sentAt, mediaKey }` | Your position while playing |
| `media-buffering` | `{ buffering, currentTime }` | Buffering started or ended |
| `request-sync` | — | Ask everyone else for their position |
| `sync-state-response` | `{ to, state: { hasMedia, mediaKey, isPlaying, currentTime, playbackRate, sentAt } }` | Answer to one person's sync request |
| `chat-message` | `{ message }` | Chat (1–500 characters, rate-limited) |
| `call-join` | `{ video }` | Join (or start) the room's call |
| `call-leave` | — | Leave the call |
| `webrtc-offer` / `webrtc-answer` | `{ to, offer }` / `{ to, answer }` | Call signaling with one person in the call |
| `webrtc-ice-candidate` | `{ to, candidate }` | Call ICE candidate |
| `file-rtc-offer` / `file-rtc-answer` | `{ to, tid, offer }` / `{ to, tid, answer }` | File transfer signaling with one person |
| `file-rtc-ice` | `{ to, tid, candidate, role: 'sender' \| 'receiver' }` | File transfer ICE candidate |
| `live-request` | `{ to, fileId, quality }` | Ask the sharer for a lower-quality stream (`1080p`, `720p`, `480p`), or `original` to end it |
| `live-refused` | `{ to, fileId, reason }` | The sharer can't stream: `unsupported`, `not-sharing` or `failed` |
| `live-offer` / `live-answer` | `{ to, sid, fileId, offer }` / `{ to, sid, answer }` | Lower-quality stream signaling |
| `live-ice` | `{ to, sid, candidate, role: 'host' \| 'viewer' }` | Lower-quality stream ICE candidate |
| `activity` | — | "Still here" (sent by the client while active) |
| `ping` | `{ timestamp }` | Latency and clock check |

### Server → Client
| Event | Payload |
|---|---|
| `room-joined` | `{ roomCode, socketId, seat, userCount, maxUsers, members: [{ socketId, seat }] }` |
| `user-joined` | `{ socketId, seat, userCount, rejoined, replacedSocketId }` |
| `user-left` | `{ socketId, seat, userCount }` |
| `room-error` | `{ code, message, fatal }`. Codes: `INVALID_CODE`, `ROOM_NOT_FOUND`, `ROOM_FULL`, `RATE_LIMITED`, `JOIN_FAILED`, `CHAT_RATE_LIMITED` |
| `idle-warning` | `{ secondsLeft }` |
| `kicked` | `{ reason }` (inactivity, or the room was opened in another tab) |
| `pong` | `{ timestamp, serverTimestamp }` |
| `chat-message` | `{ id, message, fromSocketId, seat, timestamp }` |
| `call-members` | `{ members: [{ socketId, seat, video, order }] }`, sent when the call changes and to newcomers |
| `sync-state-request` | — |
| Relayed events | `playback-*`, `media-buffering`, `sync-state-response`, `webrtc-*`, `file-rtc-*`, `live-*` |

---

## 🏗 Production Deployment

### Docker

`docker-compose.yml` at the root:

```yaml
services:
  mongodb:
    image: mongo:7
    volumes:
      - mongo-data:/data/db
    # No published port: only the server needs to reach it.

  server:
    build: ./server
    ports:
      - "5000:5000"
    environment:
      - PORT=5000
      - MONGO_URI=mongodb://mongodb:27017/watchparty
      - CLIENT_URL=https://your-frontend-domain.com
      - TRUST_PROXY=1            # if a reverse proxy sits in front
      - NODE_ENV=production
    depends_on:
      - mongodb

  client:
    build:
      context: ./client
      args:
        # NEXT_PUBLIC_* values are baked in at build time.
        NEXT_PUBLIC_SERVER_URL: https://your-backend-domain.com
    ports:
      - "3000:3000"
    depends_on:
      - server

volumes:
  mongo-data:
```

**`server/Dockerfile`:**
```dockerfile
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
EXPOSE 5000
CMD ["node", "index.js"]
```

**`client/Dockerfile`:**
```dockerfile
FROM node:20-alpine AS builder
WORKDIR /app
ARG NEXT_PUBLIC_SERVER_URL
ARG NEXT_PUBLIC_TURN_URL
ARG NEXT_PUBLIC_TURN_USERNAME
ARG NEXT_PUBLIC_TURN_CREDENTIAL
ENV NEXT_TELEMETRY_DISABLED=1
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=builder /app/package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/next.config.js ./
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next ./.next
EXPOSE 3000
CMD ["npm", "start"]
```

```bash
docker compose up -d --build
```

### Manual VPS (e.g. Ubuntu + Nginx)

```bash
# Backend
cd server
npm ci --omit=dev
npm install -g pm2
pm2 start index.js --name watch-party-server
pm2 save && pm2 startup

# Frontend
cd client
npm ci
NEXT_PUBLIC_SERVER_URL=https://api.yourdomain.com npm run build
pm2 start npm --name watch-party-client -- start
```

Nginx (set `TRUST_PROXY=1` on the server):

```nginx
# Backend (WebSocket support required)
server {
    listen 80;
    server_name api.yourdomain.com;

    location / {
        proxy_pass http://localhost:5000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 86400;
    }
}

# Frontend
server {
    listen 80;
    server_name yourdomain.com;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
    }
}
```

Serve both over HTTPS (e.g. with Certbot): browsers need HTTPS for camera and microphone access and for progressive playback.

### Vercel + Railway

**Backend → Railway:** connect the repo with `server` as the root directory, and set `CLIENT_URL`, `TRUST_PROXY=1` and, optionally, `MONGO_URI`.

**Frontend → Vercel:** import the repo with `client` as the root directory, and set `NEXT_PUBLIC_SERVER_URL` (plus the TURN variables, if you use a TURN server).

> ⚠️ **TURN:** for people behind strict NATs or firewalls, calls and file sharing need a TURN relay (e.g. Metered, Twilio, or your own coturn). Set `NEXT_PUBLIC_TURN_URL`, `NEXT_PUBLIC_TURN_USERNAME` and `NEXT_PUBLIC_TURN_CREDENTIAL` and rebuild the client.

---

## 🎮 Keyboard Shortcuts (Video Player)

| Key | Action |
|---|---|
| `Space` / `K` | Play / Pause |
| `F` | Toggle fullscreen |
| `M` | Toggle mute |
| `→` / `←` | Seek ±5 seconds |
| `↑` / `↓` | Volume ±10% |

---

## 🔧 Troubleshooting

| Issue | Fix |
|---|---|
| "Can't reach the server" on create | Is the server running? Check `/health`. Is `CLIENT_URL` set to the frontend's origin? |
| "Room not found" | Rooms are deleted after being empty for `ROOM_EMPTY_TTL_MINUTES`; memory-mode rooms are lost on restart |
| The shared video doesn't start | Check the format (H.264/AAC MP4 is the safest). Try adding `?nostream` to the room URL to rule out progressive playback |
| Playback keeps pausing to buffer | The sender's upload is slower than the video's bitrate times the number of viewers. Let more of it arrive first, or use a lower-bitrate file |
| "In memory (low disk space)" | The browser couldn't store the file on disk; very large files may not fit |
| Call or file transfer never connects | Different networks may need a TURN server (see above) |
| Call video gets blurry with more people | Expected: each person's video is sent smaller as the call grows, so everyone's upload keeps up |
| MKV doesn't play | Depends on the codecs inside. Convert to MP4 (H.264/AAC) or WebM |
| AVI rejected | Browsers can't play AVI. Convert it first |
| No sound in a call | Check the browser's microphone permission |
| "Can't send lower qualities" | The person sharing uses Firefox or Safari. They can share from Chrome or Edge, or everyone watches the original |
| A lower quality looks choppy | The sharer's computer encodes one stream per lower-quality viewer. Fewer people on a lower quality, or the original, helps |

---

## 🛡 Security Notes

- No accounts: a room is protected only by its 5-digit code (100,000 possible codes). Failed lookups and joins are rate-limited per IP, and rooms expire, which makes guessing slow. Don't share anything sensitive.
- The server enforces room membership: only members can send chat, playback or signaling events, and they only reach people in the same room. Targeted signaling (`to`) is only delivered to a member of the same room, and call signaling only between people in the call.
- All socket payloads are validated (types, ranges, sizes). Socket messages are capped at 256 KB and HTTP bodies at 10 KB.
- Rate limits: room creation, failed room lookups, chat messages and overall socket events.
- Media files travel directly between browsers (DTLS-encrypted WebRTC) and are never uploaded to the server. Received files are cached in the browser's IndexedDB until another file replaces them or for up to 24 hours.

---

## 📝 License

MIT — free to use and modify.
