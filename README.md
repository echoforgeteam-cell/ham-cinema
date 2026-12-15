# Ham Cinema Backend

A small Node.js WebSocket service for Ham Cinema Director Mode.

## Endpoints

- `GET /healthz` — health and protocol version.
- `POST /api/rooms` — create a private room.
- `GET /ws` (WebSocket upgrade) — client transport.

## Create a room

Send JSON to `POST /api/rooms`:

```json
{ "viewer_pin": "six-or-more-digits" }
```

The server returns a random `room_code`, a one-time `host_token`, an expiry time, and the viewer limit. Keep the host token private. Share the room code and viewer PIN only with invited viewers. Room creation is rate-limited.

## WebSocket protocol v1

The client first sends:

```json
{
  "type": "client.hello",
  "protocol_version": 1,
  "client": "ham-cinema-cef",
  "plugin_version": "..."
}
```

The server replies with `server.hello` and supported capabilities.

Then join with one of these messages:

Host:

```json
{ "type": "room.join", "role": "host", "room_code": "ROOMCODE", "host_token": "..." }
```

Viewer:

```json
{ "type": "room.join", "role": "viewer", "room_code": "ROOMCODE", "viewer_pin": "123456" }
```

Successful joins receive `room.joined`; everyone in the room receives `room.presence` updates. `room.leave` leaves the current room. A room allows one connected host and up to 12 viewers.

## Current limitations

- Rooms are held in memory and disappear when the service restarts or the room expires.
- Rooms expire after four hours, or 30 minutes after becoming empty.
- The current CEF plugin still needs room-creation/join UI and client-side room protocol support.
- Browser-control broadcasts are not implemented. The server deliberately rejects other message types until the plugin has explicit host controls and a safe action allowlist.

## Local development

```sh
npm install
npm start
``

The server listens on `PORT` (default `10000`) and binds to `0.0.0.0`.
