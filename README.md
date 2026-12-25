# Connecta Backend

Real-time private 1-to-1 chat backend built with Node.js, Express 5, Socket.IO, MongoDB (Mongoose), JWT, and Zod. See [API_CONTRACT.md](./API_CONTRACT.md) for the full REST and Socket.IO contract.

## Requirements

- Node.js `>= 20.0.0`
- MongoDB (local `mongod` or MongoDB Atlas)

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Create a local environment file from the template (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
3. Update `.env` with your local `MONGODB_URI` and unique 32+ character `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` values.
4. Start the server:
   - Development (auto-reload): `npm run dev`
   - Production: `npm start`
5. Run automated tests:
   ```bash
   npm test
   ```

## Required Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | `development`, `production`, or `test` |
| `PORT` | No | `3000` | HTTP/Socket.IO port (Railway sets `PORT` automatically) |
| `TRUST_PROXY` | No | `1` in `production`, `0` otherwise | Number of trusted reverse proxies (`1` behind Railway) |
| `CLIENT_ORIGIN` | Yes (prod) | `http://localhost:3000` | Comma-separated CORS allowlist (never `*`) |
| `MONGODB_URI` | Yes | — | MongoDB / MongoDB Atlas connection URI |
| `JWT_ACCESS_SECRET` | Yes | — | Secret (`>= 32` chars) for signing short-lived access JWTs |
| `JWT_REFRESH_SECRET` | Yes | — | Distinct secret (`>= 32` chars) for refresh JWTs |
| `JWT_ACCESS_EXPIRES_IN` | No | `15m` | Access JWT TTL (`ms`, `s`, `m`, `h`, `d`) |
| `JWT_REFRESH_EXPIRES_IN` | No | `7d` | Refresh JWT & cookie TTL (`ms`, `s`, `m`, `h`, `d`) |
| `BCRYPT_ROUNDS` | No | `12` | bcrypt cost factor (`>= 10` outside `test`) |

## Railway Deployment

1. **Provision MongoDB Atlas**:
   - Create a MongoDB Atlas cluster and database user.
   - Configure Atlas Network Access (allow Railway egress IPs or `0.0.0.0/0` with strong credentials and TLS).
   - Copy the `mongodb+srv://...` connection string.
2. **Create Railway Service**:
   - Connect your GitHub repository to a new Railway project.
   - Railway runs `npm start` (`node server/server.js`), binding `0.0.0.0:$PORT`.
   - Express serves static frontend assets from `public/` on the same service when present.
3. **Set Railway Variables**:
   - `NODE_ENV=production`
   - `TRUST_PROXY=1`
   - `CLIENT_ORIGIN=https://<your-railway-domain>.up.railway.app`
   - `MONGODB_URI=<your-atlas-srv-uri>`
   - `JWT_ACCESS_SECRET=<random-32+-char-secret>`
   - `JWT_REFRESH_SECRET=<distinct-random-32+-char-secret>`
   - Optional: `JWT_ACCESS_EXPIRES_IN=15m`, `JWT_REFRESH_EXPIRES_IN=7d`, `BCRYPT_ROUNDS=12`
4. **Configure Healthcheck**:
   - Set Railway's healthcheck path to `/health` (returns HTTP `200` with `{ "ok": true, "data": { "status": "ok", ... } }`).
5. **Security Notes**:
   - With `NODE_ENV=production` and `TRUST_PROXY=1`, refresh cookies are issued with `HttpOnly`, `Secure`, and `SameSite=Strict`, and rate limiting uses the forwarded client IP safely behind Railway's proxy.
