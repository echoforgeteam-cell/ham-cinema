"use strict";

const http = require("node:http");
const { WebSocketServer, WebSocket } = require("ws");

const PORT = Number.parseInt(process.env.PORT || "10000", 10);
const PROTOCOL_VERSION = 1;
const SERVER_NAME = "ham-cinema";

const server = http.createServer((request, response) => {
  if (request.url === "/healthz") {
    response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify({
      ok: true,
      service: SERVER_NAME,
      protocol_version: PROTOCOL_VERSION
    }));
    return;
  }

  response.writeHead(404, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify({ error: "not_found" }));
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
      websocket.send(JSON.stringify({
        type: "server.hello",
        protocol_version: PROTOCOL_VERSION,
        server: SERVER_NAME
      }));
      return;
    }

    // Room membership and authorized director commands are deliberately
    // not accepted yet. They will be added with explicit host/viewer roles.
    if (message.type === "client.ping") {
      websocket.send(JSON.stringify({ type: "server.pong" }));
      return;
    }

    websocket.send(JSON.stringify({
      type: "server.error",
      code: "not_implemented",
      message: "This protocol operation is not available yet."
    }));
  });

  websocket.on("error", (error) => {
    console.warn("WebSocket client error:", error.message);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Ham Cinema backend listening on port ${PORT}`);
});

function shutdown() {
  for (const websocket of sockets.clients) {
    websocket.close(1001, "Server shutting down");
  }
  sockets.close(() => {
    server.close(() => process.exit(0));
  });
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
