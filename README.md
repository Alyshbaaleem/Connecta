# Connecta

Real-time private 1-to-1 chat web app built with Node.js, Express 5, Socket.IO, MongoDB, and a zero-framework vanilla JS frontend.

**Live Demo:** https://connecta-production-bf3223ac.up.railway.app

## Screenshots

| Sign In | Chat Workspace |
| --- | --- |
| ![Connecta Login](docs/login.png) | ![Connecta Chat](docs/chat.png) |

## Features

- **Authentication & Multi-Tab Session Sync**: Signup, login (username or email), logout, in-memory JWT access tokens, and rotating `HttpOnly` refresh cookies with reuse-detection family revocation. Concurrent refreshes are serialized across tabs via `navigator.locks`, and login/logout state syncs across tabs via `BroadcastChannel`.
- **1-to-1 Real-Time Messaging**: User search, deduplicated 1-to-1 conversations, cursor-paginated conversation list and message history, Socket.IO acknowledgements, typing indicators, scoped online/offline presence, and **Sent / Delivered / Read** receipts.
- **Reconnect Recovery**: Syncs missed messages (`messages:sync`) and reloads active conversation history on reconnect so missed delivery/read ticks stay up to date.
- **Offline Queue**: Persists unsent messages per user in IndexedDB (`Pending` / `Failed` states) without a service worker.
- **Security & Responsive UI**: Helmet CSP (no inline scripts or styles), `textContent`-only rendering, CORS origin allowlist, REST and socket rate limiting, and a responsive layout with single-pane mobile navigation.

See [API_CONTRACT.md](./API_CONTRACT.md) for the full REST and Socket.IO contract.

## Tech Stack

- **Backend**: Node.js `>= 22`, Express 5, Socket.IO, Mongoose (MongoDB), Zod, `jsonwebtoken`, `bcryptjs`, `helmet`, `cors`, `express-rate-limit`
- **Frontend**: HTML5, CSS3, vanilla ES modules, Socket.IO client, IndexedDB, `navigator.locks`, `BroadcastChannel`

## How Offline Messaging Works

1. When you send a message, the client generates a UUID `clientId` and writes the message to IndexedDB (`connecta_offline_v1`, `outbox` store) scoped by `userId` with an `autoIncrement` `seq` number, displaying it immediately as **Pending**.
2. Draining is serialized across open tabs per user via `navigator.locks` (`connecta_outbox_drain_<userId>`) and mirrored to sibling tabs via `BroadcastChannel`, preventing duplicate or out-of-order sends.
3. On reconnect, if the in-memory access token is expired or expiring, the Socket.IO client refreshes it before the handshake, then sends pending items in `seq` order using their original `clientId`.
4. The server deduplicates by `(senderId, clientId)` before emitting, and the client deletes a queued record from IndexedDB **only after** receiving a successful server acknowledgement.
5. On `RATE_LIMITED`, the item stays queued with exponential backoff and retries automatically. Permanent errors (`VALIDATION_ERROR`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `BAD_REQUEST`) mark the item as **Failed** (with **Retry** / **Remove** actions) without blocking subsequent pending messages.

## Local Setup

### Prerequisites

- Node.js `>= 22`
- MongoDB (local `mongod` or MongoDB Atlas)

### Steps

1. Install dependencies:
   ```bash
   npm install
   ```
2. Create a local environment file from the template (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
3. Fill in `.env` with your MongoDB URI and distinct 32+ character JWT secrets.
4. Start the server:
   - Development (watch mode): `npm run dev`
   - Production: `npm start`
5. Open `http://localhost:3000`.

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | `development`, `production`, or `test` |
| `PORT` | No | `3000` | HTTP/Socket.IO port (Railway sets `PORT` automatically) |
| `TRUST_PROXY` | No | `1` in `production`, `0` otherwise | Number of trusted reverse proxies (`1` behind Railway) |
| `CLIENT_ORIGIN` | Yes (prod) | `http://localhost:3000` | Comma-separated CORS allowlist (never `*`) |
| `MONGODB_URI` | Yes | `mongodb://127.0.0.1:27017/connecta` (example) | MongoDB / MongoDB Atlas connection URI |
| `JWT_ACCESS_SECRET` | Yes | — | `<32+-char-random-access-secret>` |
| `JWT_REFRESH_SECRET` | Yes | — | `<distinct-32+-char-random-refresh-secret>` |
| `JWT_ACCESS_EXPIRES_IN` | No | `15m` | Access JWT TTL (`ms`, `s`, `m`, `h`, `d`) |
| `JWT_REFRESH_EXPIRES_IN` | No | `7d` | Refresh JWT & cookie TTL (`ms`, `s`, `m`, `h`, `d`) |
| `BCRYPT_ROUNDS` | No | `12` | bcrypt cost factor (`>= 10` outside `test`) |

## Tests

Run the automated test suite (`20` tests covering auth, chat REST + Socket.IO, and security hardening using in-memory model stores):

```bash
npm test
```

## Railway Deployment

1. **Provision MongoDB Atlas**: Create a cluster and database user, configure network access, and copy your `mongodb+srv://...` URI.
2. **Create a Railway Service**: Connect your GitHub repo. Railway runs `npm start` (`node server/server.js`), binding `0.0.0.0:$PORT`, and Express serves `public/` on the same origin.
3. **Set Variables**:
   - `NODE_ENV=production`
   - `TRUST_PROXY=1`
   - `CLIENT_ORIGIN=https://<your-railway-domain>.up.railway.app`
   - `MONGODB_URI=<your-atlas-srv-uri>`
   - `JWT_ACCESS_SECRET=<32+-char-random-secret>`
   - `JWT_REFRESH_SECRET=<distinct-32+-char-random-secret>`
   - Optional: `JWT_ACCESS_EXPIRES_IN=15m`, `JWT_REFRESH_EXPIRES_IN=7d`, `BCRYPT_ROUNDS=12`
4. **Healthcheck**: Point Railway's healthcheck path to `/health` (returns HTTP `200` with `{ "ok": true, "data": { "status": "ok", ... } }`).
