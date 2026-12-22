# Real-time WebSocket Updates

The backend exposes a Socket.IO gateway at namespace `/realtime` for low-latency client updates alongside the REST API.

## Connecting

Authenticate during the Socket.IO handshake with the same JWT access token used for REST requests. Pass the token in `auth.token` (preferred) or the `Authorization: Bearer <token>` header. Refresh tokens and missing/invalid/expired tokens are rejected and the socket is disconnected.

```ts
import { io } from 'socket.io-client';

const socket = io('https://api.example.com/realtime', {
  auth: { token: accessToken },
  transports: ['websocket'],
});
```

On success the server joins the socket to `user:<userId>` and emits:

```json
{ "event": "connected", "data": { "userId": "<id>", "socketId": "<socketId>" } }
```

On failure the client receives an `unauthorized` event (`{ message }`) before disconnect.

CORS origins come from `FRONTEND_URL` (comma-separated), falling back to `CORS_ORIGIN` and then `http://localhost:3000`.

## Client Events

| Event | Payload | Response event | Description |
| --- | --- | --- | --- |
| `ping` | — | `pong` | Liveness check with server timestamp |
| `course:subscribe` | `{ "courseId": "<id>" }` | `course:subscribed` | Join course room `course:<id>` |
| `course:unsubscribe` | `{ "courseId": "<id>" }` | `course:unsubscribed` | Leave course room |

Invalid payloads or unauthenticated sockets receive an `error` event with `{ message }`.

## Server Events

| Event | Room | Trigger |
| --- | --- | --- |
| `notification:new` | `user:<userId>` | Any call to `NotificationsService.notifyUser` (new in-app notification) |
| `notification:read` | `user:<userId>` | `NotificationsService.markRead` updates unread count |
| `enrollment:created` | `course:<courseId>` | New enrollment persisted by `EnrollmentsService.create` |

Example `notification:new` payload:

```json
{
  "id": "notif-1",
  "userId": "user-1",
  "type": "ENROLLMENT_CONFIRMED",
  "title": "Enrollment confirmed!",
  "message": "You are now enrolled in \"Tailoring 101\".",
  "data": { "courseId": "course-1", "txHash": "..." },
  "read": false,
  "createdAt": "2026-01-01T00:00:00.000Z"
}
```

`RealtimeService` is optional in service constructors, so background jobs and unit tests continue to work when no WebSocket server is attached; emits become no-ops.
