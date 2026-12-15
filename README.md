# Ham Cinema Backend

The first backend milestone is a small Node.js WebSocket service that matches the
current ClassiCube CEF plugin transport handshake.

## Endpoints

- `GET /healthz` — service health and protocol version.
- `GET /ws` (WebSocket upgrade) — Director Mode transport endpoint.

## Protocol v1

The client begins with:

```json
{
  "type": "client.hello",
  "protocol_version": 1,
  "client": "ham-cinema-cef",
  "plugin_version": "..."
}
```

The server replies:

```json
{
  "type": "server.hello",
  "protocol_version": 1,
  "server": "ham-cinema"
}
```

The server currently supports only the handshake and a basic ping/pong.
Room membership, host/viewer roles, invitations, and synchronized browser
actions are intentionally not implemented yet. Those require an explicit
authorization protocol before any client can issue browser-control commands.

## Local development

```sh
npm install
npm start
```

The server listens on `PORT` (default `10000`) and binds to `0.0.0.0`.
