# Connecta API Contract (v1)

Single source of truth between the Connecta backend (`server/`) and frontend (`public/`).

- **Base HTTP URL**: `/api/v1`
- **Content-Type**: `application/json; charset=utf-8`
- **Socket.IO Path**: `/socket.io` (default)
- **Timestamps**: ISO 8601 UTC strings (e.g., `"2026-12-25T14:00:00.000Z"`)
- **IDs**: 24-character hex MongoDB ObjectId strings

---

## 1. Common Response & Error Format

### 1.1 Success Envelope (REST & Socket.IO Ack)
```json
{
  "ok": true,
  "data": {}
}
```

### 1.2 Error Envelope (REST & Socket.IO Ack)
All REST errors (`4xx`/`5xx`) and Socket.IO acknowledgement failures follow this exact structure:

```json
{
  "ok": false,
  "error": {
    "code": "ERROR_CODE",
    "message": "Human-readable description of the error",
    "details": [
      {
        "field": "fieldName",
        "message": "Field-specific validation message"
      }
    ],
    "requestId": "req_01J..."
  }
}
```

- `details`: Optional array; included primarily for `VALIDATION_ERROR`, omitted or `[]` otherwise.
- `requestId`: Server-generated request correlation ID (omitted on Socket.IO acks if not applicable).

### 1.3 Standard Error Codes

| HTTP Status | `error.code` | When used |
| --- | --- | --- |
| `400` | `VALIDATION_ERROR` | Request body, query, or params failed Zod validation |
| `400` | `BAD_REQUEST` | Malformed JSON or invalid business action (e.g., chatting with self) |
| `401` | `UNAUTHORIZED` | Missing, invalid, or expired access/refresh token, or wrong credentials |
| `403` | `FORBIDDEN` | Authenticated user is not a participant of the requested resource |
| `404` | `NOT_FOUND` | Endpoint, user, conversation, or message does not exist |
| `409` | `CONFLICT` | Duplicate username/email or duplicate resource state |
| `413` | `PAYLOAD_TOO_LARGE` | Request body exceeds the 16 KB JSON size limit |
| `429` | `RATE_LIMITED` | Too many requests from client/IP or socket |
| `500` | `INTERNAL_ERROR` | Unhandled server error (never exposes stack traces in production) |

---

## 2. Authentication Model

- **Access Token**: Short-lived JWT (`15m`), sent in REST header `Authorization: Bearer <accessToken>` and Socket.IO `auth: { token: "<accessToken>" }`.
- **Refresh Token**: Long-lived token (`7d`), stored hashed in MongoDB and delivered as an `HttpOnly`, `SameSite=Strict` (or `Lax` if cross-origin), `Path=/api/v1/auth` cookie (`connecta_refresh`).
  - *Note for IndexedDB frontend*: Do **not** store the refresh token in `localStorage` or `IndexedDB`. Keep `accessToken` in memory and call `POST /api/v1/auth/refresh` on page reload or `401`.

---

## 3. REST Endpoints

### 3.1 Health

#### `GET /health` and `GET /api/v1/health`
- **Auth**: Public
- **Response `200`**:
```json
{
  "ok": true,
  "data": {
    "status": "ok",
    "timestamp": "2026-12-25T14:00:00.000Z"
  }
}
```

---

### 3.2 Auth (`/api/v1/auth`)

#### `POST /api/v1/auth/signup`
- **Auth**: Public (rate-limited)
- **Request Body**:
```json
{
  "name": "Alice",
  "username": "alice_01",
  "email": "alice@example.com",
  "password": "StrongPassword123!"
}
```
  - `name`: string, `1..50` chars (trimmed)
  - `username`: string, `3..30` chars, lowercase alphanumeric + `_` (`^[a-z0-9_]{3,30}$`)
  - `email`: valid email, normalized lowercase
  - `password`: string, `8..128` chars
- **Response `201`** (also sets `connecta_refresh` `HttpOnly` cookie):
```json
{
  "ok": true,
  "data": {
    "accessToken": "eyJ...",
    "user": {
      "id": "676b...",
      "name": "Alice",
      "username": "alice_01",
      "email": "alice@example.com",
      "lastSeen": "2026-12-25T14:00:00.000Z",
      "createdAt": "2026-12-25T14:00:00.000Z"
    }
  }
}
```
- **Errors**: `400 VALIDATION_ERROR`, `409 CONFLICT`, `429 RATE_LIMITED`

#### `POST /api/v1/auth/login`
- **Auth**: Public (rate-limited)
- **Request Body**:
```json
{
  "identifier": "alice_01",
  "password": "StrongPassword123!"
}
```
  - `identifier`: username or email (trimmed, lowercased)
  - `password`: non-empty string
- **Response `200`** (also sets `connecta_refresh` `HttpOnly` cookie):
```json
{
  "ok": true,
  "data": {
    "accessToken": "eyJ...",
    "user": {
      "id": "676b...",
      "name": "Alice",
      "username": "alice_01",
      "email": "alice@example.com",
      "lastSeen": "2026-12-25T14:00:00.000Z",
      "createdAt": "2026-12-25T14:00:00.000Z"
    }
  }
}
```
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `429 RATE_LIMITED`

#### `POST /api/v1/auth/refresh`
- **Auth**: `connecta_refresh` cookie
- **Request Body**: Empty
- **Response `200`** (rotates refresh token cookie):
```json
{
  "ok": true,
  "data": {
    "accessToken": "eyJ..."
  }
}
```
- **Errors**: `401 UNAUTHORIZED`

#### `POST /api/v1/auth/logout`
- **Auth**: `connecta_refresh` cookie (or Bearer token; clears cookie and revokes active refresh session)
- **Request Body**: Empty
- **Response `200`**:
```json
{
  "ok": true,
  "data": {
    "loggedOut": true
  }
}
```

#### `GET /api/v1/auth/me`
- **Auth**: Bearer access token
- **Response `200`**:
```json
{
  "ok": true,
  "data": {
    "user": {
      "id": "676b...",
      "name": "Alice",
      "username": "alice_01",
      "email": "alice@example.com",
      "lastSeen": "2026-12-25T14:00:00.000Z",
      "createdAt": "2026-12-25T14:00:00.000Z"
    }
  }
}
```
- **Errors**: `401 UNAUTHORIZED`

---

### 3.3 Users (`/api/v1/users`)

Public user projection (never includes `email` or `passwordHash`):
```json
{
  "id": "676b...",
  "name": "Bob",
  "username": "bob_02",
  "isOnline": true,
  "lastSeen": "2026-12-25T14:00:00.000Z"
}
```

#### `GET /api/v1/users/search?q=<query>&limit=<limit>`
- **Auth**: Bearer access token
- **Query Params**:
  - `q`: string, `2..30` chars (matches `username` prefix or `name`, excludes current user)
  - `limit`: optional integer `1..20`, default `10`
- **Response `200`**:
```json
{
  "ok": true,
  "data": {
    "users": [
      {
        "id": "676b...",
        "name": "Bob",
        "username": "bob_02",
        "isOnline": false,
        "lastSeen": "2026-12-25T13:45:00.000Z"
      }
    ]
  }
}
```
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`

#### `GET /api/v1/users/:userId`
- **Auth**: Bearer access token
- **Response `200`**:
```json
{
  "ok": true,
  "data": {
    "user": {
      "id": "676b...",
      "name": "Bob",
      "username": "bob_02",
      "isOnline": false,
      "lastSeen": "2026-12-25T13:45:00.000Z"
    }
  }
}
```
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND`

---

### 3.4 Conversations (`/api/v1/conversations`)

All conversations are strictly 1-to-1 between two distinct users (`pairKey` unique per user pair).

#### `GET /api/v1/conversations?before=<cursor>&limit=<limit>`
- **Auth**: Bearer access token
- **Query Params**:
  - `before`: optional ISO timestamp or opaque cursor from `nextCursor`
  - `limit`: optional integer `1..50`, default `20`
- **Response `200`**:
```json
{
  "ok": true,
  "data": {
    "conversations": [
      {
        "id": "676c...",
        "participant": {
          "id": "676b...",
          "name": "Bob",
          "username": "bob_02",
          "isOnline": true,
          "lastSeen": "2026-12-25T14:00:00.000Z"
        },
        "lastMessage": {
          "id": "676d...",
          "senderId": "676b...",
          "content": "Hey!",
          "status": "delivered",
          "createdAt": "2026-12-25T13:59:00.000Z"
        },
        "unreadCount": 1,
        "updatedAt": "2026-12-25T13:59:00.000Z"
      }
    ],
    "nextCursor": null,
    "hasMore": false
  }
}
```
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`

#### `POST /api/v1/conversations`
Finds existing 1-to-1 conversation with `participantId` or creates one.
- **Auth**: Bearer access token
- **Request Body**:
```json
{
  "participantId": "676b..."
}
```
- **Response `200` (existing) or `201` (created)**:
```json
{
  "ok": true,
  "data": {
    "conversation": {
      "id": "676c...",
      "participant": {
        "id": "676b...",
        "name": "Bob",
        "username": "bob_02",
        "isOnline": false,
        "lastSeen": "2026-12-25T13:45:00.000Z"
      },
      "lastMessage": null,
      "unreadCount": 0,
      "updatedAt": "2026-12-25T14:00:00.000Z"
    }
  }
}
```
- **Errors**: `400 BAD_REQUEST` (self-chat), `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND`

#### `GET /api/v1/conversations/:conversationId`
- **Auth**: Bearer access token (must be a participant)
- **Response `200`**: Same shape as `POST /api/v1/conversations`
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

---

### 3.5 Messages (`/api/v1/conversations/:conversationId/messages`)

Message object shape:
```json
{
  "id": "676d...",
  "conversationId": "676c...",
  "senderId": "676a...",
  "clientId": "550e8400-e29b-41d4-a716-446655440000",
  "content": "Hello Bob",
  "status": "sent",
  "deliveredAt": null,
  "readAt": null,
  "createdAt": "2026-12-25T14:00:00.000Z"
}
```
- `status`: `"sent" | "delivered" | "read"`
- `clientId`: Client-generated UUID/string (`1..64` chars) paired with `senderId` (`unique: { senderId, clientId }`) to deduplicate IndexedDB retries and Socket/REST fallback sends.

#### `GET /api/v1/conversations/:conversationId/messages?before=<messageId>&limit=<limit>`
- **Auth**: Bearer access token (must be a participant)
- **Query Params**:
  - `before`: optional message ObjectId (returns messages strictly older than `before`)
  - `after`: optional message ObjectId (for incremental sync after reconnect, returns newer messages; mutually exclusive with `before`)
  - `limit`: optional integer `1..100`, default `50`
- **Response `200`**:
```json
{
  "ok": true,
  "data": {
    "messages": [],
    "nextCursor": null,
    "hasMore": false
  }
}
```
  - Ordered newest-first when using `before` (or default), oldest-first when using `after` so client IndexedDB can append in order.
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

#### `POST /api/v1/conversations/:conversationId/messages`
REST fallback for sending a message when WebSocket is unavailable.
- **Auth**: Bearer access token (must be a participant)
- **Request Body**:
```json
{
  "clientId": "550e8400-e29b-41d4-a716-446655440000",
  "content": "Hello Bob"
}
```
  - `content`: trimmed non-empty string, `1..4000` chars
- **Response `201` (new) or `200` (idempotent duplicate of same `clientId`)**:
```json
{
  "ok": true,
  "data": {
    "message": {
      "id": "676d...",
      "conversationId": "676c...",
      "senderId": "676a...",
      "clientId": "550e8400-e29b-41d4-a716-446655440000",
      "content": "Hello Bob",
      "status": "sent",
      "deliveredAt": null,
      "readAt": null,
      "createdAt": "2026-12-25T14:00:00.000Z"
    }
  }
}
```
- **Side Effect**: Emits `message:new` to the recipient's active Socket.IO room.
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `429 RATE_LIMITED`

#### `PATCH /api/v1/conversations/:conversationId/read`
Marks all messages sent by the other participant up to `upToMessageId` (inclusive) as `"read"`.
- **Auth**: Bearer access token (must be a participant)
- **Request Body**:
```json
{
  "upToMessageId": "676d..."
}
```
- **Response `200`**:
```json
{
  "ok": true,
  "data": {
    "updatedCount": 3,
    "readAt": "2026-12-25T14:01:00.000Z"
  }
}
```
- **Side Effect**: Emits `message:status` (`status: "read"`) to the sender's active Socket.IO room.
- **Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`

---

## 4. Socket.IO Events

### 4.1 Connection & Authentication
- Client connects with:
```js
io({
  auth: { token: accessToken }
});
```
- On invalid/expired token, server rejects connection in middleware (`connect_error` with `err.message = "UNAUTHORIZED"` and `err.data = { code: "UNAUTHORIZED", message: "..." }`).
- On success, server joins socket to `user:<userId>`. Clients never emit room-join events.

### 4.2 Client -> Server Events (with Ack Callback)

Every Client -> Server event requiring persistence accepts an optional Socket.IO acknowledgement callback `ack(response)` returning `{ ok: true, data }` or `{ ok: false, error }`.

#### `message:send`
- **Payload**:
```json
{
  "conversationId": "676c...",
  "clientId": "550e8400-e29b-41d4-a716-446655440000",
  "content": "Hello Bob"
}
```
- **Ack**: `{ "ok": true, "data": { "message": { ... } } }`
- **Behavior**: Saves to MongoDB before emitting; deduplicates by `(senderId, clientId)`.
- **Broadcast**: Emits `message:new` to `user:<recipientId>` and sender's other active sockets (`user:<senderId>`).

#### `message:delivered`
Sent by recipient client **only after** persisting `message:new` or synced messages locally.
- **Payload**:
```json
{
  "conversationId": "676c...",
  "messageIds": ["676d..."]
}
```
  - `messageIds`: array of `1..100` ObjectId strings (only marks messages where recipient != `senderId` and current status is `"sent"`).
- **Ack**: `{ "ok": true, "data": { "updatedCount": 1, "deliveredAt": "2026-12-25T14:00:05.000Z" } }`
- **Broadcast**: Emits `message:status` to `user:<senderId>`.

#### `message:read`
Sent by recipient client **only when** the conversation is actively opened.
- **Payload**:
```json
{
  "conversationId": "676c...",
  "upToMessageId": "676d..."
}
```
- **Ack**: `{ "ok": true, "data": { "updatedCount": 3, "readAt": "2026-12-25T14:01:00.000Z" } }`
- **Broadcast**: Emits `message:status` to `user:<senderId>` and caller's other active tabs (`user:<userId>`).

#### `messages:sync`
Fetches missed messages across all of the authenticated user's conversations after reconnect. Does **not** auto-mark `"delivered"`; the client should emit `message:delivered` after saving received messages to IndexedDB.
- **Payload**:
```json
{
  "after": "676d...",
  "afterTimestamp": "2026-12-25T14:00:00.000Z",
  "limit": 100
}
```
  - `after`: optional last-known message ObjectId (`after` and `afterTimestamp` are mutually exclusive; if both omitted, returns undelivered incoming `"sent"` messages).
  - `limit`: optional integer `1..200`, default `100`.
- **Ack**:
```json
{
  "ok": true,
  "data": {
    "messages": [],
    "hasMore": false,
    "syncedAt": "2026-12-25T14:05:00.000Z"
  }
}
```

#### `typing:start` / `typing:stop`
- **Payload**:
```json
{
  "conversationId": "676c..."
}
```
- **Ack**: Optional `{ "ok": true, "data": {} }` (or `{ "ok": false, "error": ... }` if unauthorized)
- **Broadcast**: Emits `typing:update` to `user:<recipientId>` only.

### 4.3 Server -> Client Events

#### `message:new`
```json
{
  "message": {
    "id": "676d...",
    "conversationId": "676c...",
    "senderId": "676a...",
    "clientId": "550e8400-e29b-41d4-a716-446655440000",
    "content": "Hello Bob",
    "status": "sent",
    "deliveredAt": null,
    "readAt": null,
    "createdAt": "2026-12-25T14:00:00.000Z"
  }
}
```

#### `message:status`
```json
{
  "conversationId": "676c...",
  "messageIds": ["676d..."],
  "upToMessageId": "676d...",
  "status": "delivered",
  "byUserId": "676b...",
  "at": "2026-12-25T14:00:05.000Z"
}
```
- For `"delivered"`, `messageIds` lists updated IDs (`upToMessageId` omitted/null).
- For `"read"`, `upToMessageId` indicates the cutoff (`messageIds` lists updated IDs or `[]` if batch).

#### `typing:update`
```json
{
  "conversationId": "676c...",
  "userId": "676a...",
  "isTyping": true
}
```

#### `presence:update`
Emitted **only to participants who share an existing conversation** with the user when they transition between `0 -> 1` active sockets (`isOnline: true`) or `1 -> 0` active sockets (`isOnline: false`).
```json
{
  "userId": "676b...",
  "isOnline": false,
  "lastSeen": "2026-12-25T14:05:00.000Z"
}
```
