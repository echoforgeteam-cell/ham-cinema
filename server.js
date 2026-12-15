"use strict";

const crypto = require("node:crypto");
const http = require("node:http");
const { WebSocketServer, WebSocket } = require("ws");

const PORT = Number.parseInt(process.env.PORT || "10000", 10);
const PROTOCOL_VERSION = 1;
const SERVER_NAME = "ham-cinema";
const MAX_VIEWERS = 12;
const ROOM_TTL_MS = 4 * 60 * 60 * 1000;
const EMPTY_ROOM_TTL_MS = 30 * 60 * 1000;
const CREATE_WINDOW_MS = 60 * 1000;
const CREATE_LIMIT = 10;
const rooms = new Map();
const createAttempts = new Map();

function digest(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

function safeEqual(left, right) {
  const a = digest(left);
  const b = digest(right);
  return crypto.timingSafeEqual(a, b);
}

function makeRoomCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 8; i += 1) {
    code += alphabet[crypto.randomInt(alphabet.length)];
  }
  return code;
}

function json(response, status, value) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  response.end(JSON.stringify(value));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 2048) {
        reject(new Error("body_too_large"));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(new Error("invalid_json"));
      }
    });
    request.on("error", reject);
  });
}

function allowRoomCreation(ip) {
  const now = Date.now();
  const recent = (createAttempts.get(ip) || []).filter((time) => now - time < CREATE_WINDOW_MS);
  if (recent.length >= CREATE_LIMIT) return false;
  recent.push(now);
  createAttempts.set(ip, recent);
  return true;
}

function roomCounts(room) {
  let viewers = 0;
  for (const client of room.clients) {
    if (client.role === "viewer" && client.readyState === WebSocket.OPEN) viewers += 1;
  }
  return { viewers, host_online: Boolean(room.host && room.host.readyState === WebSocket.OPEN) };
}

function sendRoomPresence(room) {
  const message = JSON.stringify({ type: "room.presence", ...roomCounts(room) });
  for (const client of room.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(message);
  }
}

function removeClient(client) {
  const room = client.room;
  if (!room) return;
  room.clients.delete(client);
  if (room.host === client) room.host = null;
  client.room = null;
  client.role = null;
  sendRoomPresence(room);
  if (room.clients.size === 0) room.emptySince = Date.now();
}

function createRoom(viewerPin) {
  let code;
  do {
    code = makeRoomCode();
  } while (rooms.has(code));

  const hostToken = crypto.randomBytes(32).toString("base64url");
  const room = {
    code,
    hostTokenHash: digest(hostToken),
    viewerPinHash: digest(viewerPin),
    createdAt: Date.now(),
    expiresAt: Date.now() + ROOM_TTL_MS,
    emptySince: null,
    host: null,
    clients: new Set()
  };
  rooms.set(code, room);
  return { room, hostToken };
}

const server = http.createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/healthz") {
    json(response, 200, {
      ok: true,
      service: SERVER_NAME,
      protocol_version: PROTOCOL_VERSION,
      active_rooms: rooms.size
    });
    return;
  }

  if (request.method === "POST" && request.url === "/api/rooms") {
    const ip = request.socket.remoteAddress || "unknown";
    if (!allowRoomCreation(ip)) {
      json(response, 429, { error: "rate_limited" });
      return;
    }

    try {
      const body = await readJson(request);
      if (typeof body.viewer_pin !== "string" || !/^\d{6,12}$/.test(body.viewer_pin)) {
        json(response, 400, { error: "viewer_pin_must_be_6_to_12_digits" });
        return;
      }
      const { room, hostToken } = createRoom(body.viewer_pin);
      json(response, 201, {
        room_code: room.code,
        host_token: hostToken,
        expires_at: new Date(room.expiresAt).toISOString(),
        max_viewers: MAX_VIEWERS
      });
    } catch (error) {
      json(response, 400, { error: error.message === "body_too_large" ? "body_too_large" : "invalid_json" });
    }
    return;
  }

  json(response, 404, { error: "not_found" });
});

const sockets = new WebSocketServer({
  noServer: true,
  maxPayload: 16 * 1024
});

server.on("upgrade", (request, socket, head) => {
  if (request.url !== "/ws") {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  sockets.handleUpgrade(request, socket, head, (websocket) => {
    sockets.emit("connection", websocket, request);
  });
});

sockets.on("connection", (websocket) => {
  let identified = false;
  let joined = false;
  const handshakeTimeout = setTimeout(() => {
    if (!identified) websocket.close(1008, "Handshake timeout");
  }, 10000);
  handshakeTimeout.unref();

  websocket.on("message", (raw, isBinary) => {
    if (isBinary) {
      websocket.close(1003, "Text JSON messages required");
      return;
    }

    let message;
    try {
      message = JSON.parse(raw.toString("utf8"));
    } catch {
      websocket.close(1007, "Invalid JSON");
      return;
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      websocket.close(1008, "Invalid message");
      return;
    }

    if (!identified) {
      if (
        message.type !== "client.hello" ||
        message.protocol_version !== PROTOCOL_VERSION ||
        message.client !== "ham-cinema-cef" ||
        typeof message.plugin_version !== "string"
      ) {
        websocket.close(1008, "Unsupported client handshake");
        return;
      }
      identified = true;
      clearTimeout(handshakeTimeout);
      websocket.send(JSON.stringify({
        type: "server.hello",
        protocol_version: PROTOCOL_VERSION,
        server: SERVER_NAME,
        capabilities: ["rooms.v1", "presence.v1"]
      }));
      return;
    }

    if (message.type === "client.ping") {
      websocket.send(JSON.stringify({ type: "server.pong" }));
      return;
    }

    if (message.type === "room.join") {
      if (joined) {
        websocket.send(JSON.stringify({ type: "server.error", code: "already_in_room" }));
        return;
      }
      if (typeof message.room_code !== "string" || typeof message.role !== "string") {
        websocket.send(JSON.stringify({ type: "server.error", code: "invalid_room_join" }));
        return;
      }

      const code = message.room_code.toUpperCase();
      const room = rooms.get(code);
      if (!room || Date.now() >= room.expiresAt) {
        websocket.send(JSON.stringify({ type: "server.error", code: "room_not_found" }));
        return;
      }

      if (message.role === "host") {
        if (typeof message.host_token !== "string" || !safeEqual(message.host_token, room.hostTokenHash.toString("hex"))) {
          // Compare against a digest without exposing whether the room exists.
          const suppliedHash = typeof message.host_token === "string" ? digest(message.host_token) : Buffer.alloc(32);
          if (!crypto.timingSafeEqual(suppliedHash, room.hostTokenHash)) {
            websocket.send(JSON.stringify({ type: "server.error", code: "invalid_credentials" }));
            return;
          }
        }
        if (room.host && room.host.readyState === WebSocket.OPEN) {
          websocket.send(JSON.stringify({ type: "server.error", code: "host_already_connected" }));
          return;
        }
        room.host = websocket;
        websocket.role = "host";
      } else if (message.role === "viewer") {
        if (typeof message.viewer_pin !== "string" || !/^\d{6,12}$/.test(message.viewer_pin) ||
            !crypto.timingSafeEqual(digest(message.viewer_pin), room.viewerPinHash)) {
          websocket.send(JSON.stringify({ type: "server.error", code: "invalid_credentials" }));
          return;
        }
        if (roomCounts(room).viewers >= MAX_VIEWERS) {
          websocket.send(JSON.stringify({ type: "server.error", code: "room_full" }));
          return;
        }
        websocket.role = "viewer";
      } else {
        websocket.send(JSON.stringify({ type: "server.error", code: "invalid_role" }));
        return;
      }

      joined = true;
      websocket.room = room;
      room.emptySince = null;
      room.clients.add(websocket);
      websocket.send(JSON.stringify({
        type: "room.joined",
        room_code: room.code,
        role: websocket.role,
        max_viewers: MAX_VIEWERS
      }));
      sendRoomPresence(room);
      return;
    }

    if (message.type === "room.leave") {
      removeClient(websocket);
      joined = false;
      websocket.send(JSON.stringify({ type: "room.left" }));
      return;
    }

    // Browser-control events are intentionally not accepted until the plugin
    // has explicit, user-visible host controls and a safe action allowlist.
    websocket.send(JSON.stringify({
      type: "server.error",
      code: "not_implemented",
      message: "This protocol operation is not available yet."
    }));
  });

  websocket.on("close", () => {
    clearTimeout(handshakeTimeout);
    removeClient(websocket);
  });
  websocket.on("error", (error) => {
    console.warn("WebSocket client error:", error.message);
  });
});

const cleanup = setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now >= room.expiresAt || (room.emptySince && now - room.emptySince >= EMPTY_ROOM_TTL_MS)) {
      for (const client of room.clients) client.close(1001, "Room expired");
      rooms.delete(code);
    }
  }
  for (const [ip, times] of createAttempts) {
    const recent = times.filter((time) => now - time < CREATE_WINDOW_MS);
    if (recent.length) createAttempts.set(ip, recent);
    else createAttempts.delete(ip);
  }
}, 60 * 1000);
cleanup.unref();

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Ham Cinema backend listening on port ${PORT}`);
});

function shutdown() {
  clearInterval(cleanup);
  for (const room of rooms.values()) {
    for (const websocket of room.clients) websocket.close(1001, "Server shutting down");
  }
  sockets.close(() => server.close(() => process.exit(0)));
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
