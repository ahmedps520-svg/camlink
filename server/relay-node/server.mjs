#!/usr/bin/env node
/**
 * CAMLINK room relay — Node.js implementation.
 *
 * A deliberately dumb message pipe used only for WebRTC signaling:
 *
 *   GET /v1/room/<32 hex chars>   (WebSocket upgrade)
 *     - every binary frame is forwarded verbatim to the other sockets in the room
 *     - the text frame "ping" is answered with "pong" and never forwarded
 *   GET /health                   -> 200 "ok"
 *
 * The relay never sees anything useful: room names are derived from the pairing
 * secret with HKDF, and every payload is AES-256-GCM encrypted end to end by the
 * two CAMLINK devices. No video ever passes through here.
 *
 * Run:  PORT=8787 node server.mjs
 */
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '0.0.0.0';
/** Comma separated list of allowed Origin headers, or "*" (default) for any. */
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? '*')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const ROOM_PATTERN = /^\/v1\/room\/([a-f0-9]{32})$/;
const MAX_SOCKETS_PER_ROOM = 6;
const MAX_FRAME_BYTES = 64 * 1024;
const RATE_WINDOW_MS = 10_000;
const RATE_MAX_FRAMES = 200;
const IDLE_TIMEOUT_MS = 90_000;

/** @type {Map<string, Set<import('ws').WebSocket>>} */
const rooms = new Map();

function originAllowed(origin) {
  if (ALLOWED_ORIGINS.includes('*')) return true;
  return typeof origin === 'string' && ALLOWED_ORIGINS.includes(origin);
}

const server = createServer((req, res) => {
  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
    res.end('ok');
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('not found');
});

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false });

server.on('upgrade', (req, socket, head) => {
  const path = (req.url ?? '').split('?')[0];
  const match = ROOM_PATTERN.exec(path);
  if (!match || !originAllowed(req.headers.origin)) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const roomId = match[1];
  const existing = rooms.get(roomId);
  if (existing && existing.size >= MAX_SOCKETS_PER_ROOM) {
    socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => join(roomId, ws));
});

function join(roomId, ws) {
  let room = rooms.get(roomId);
  if (!room) {
    room = new Set();
    rooms.set(roomId, room);
  }
  room.add(ws);

  let windowStart = Date.now();
  let framesInWindow = 0;
  let lastSeen = Date.now();

  const idleTimer = setInterval(() => {
    if (Date.now() - lastSeen > IDLE_TIMEOUT_MS) ws.terminate();
  }, IDLE_TIMEOUT_MS / 3);

  ws.on('message', (data, isBinary) => {
    lastSeen = Date.now();
    if (!isBinary) {
      if (data.toString() === 'ping') ws.send('pong');
      return;
    }
    const now = Date.now();
    if (now - windowStart > RATE_WINDOW_MS) {
      windowStart = now;
      framesInWindow = 0;
    }
    if (++framesInWindow > RATE_MAX_FRAMES) {
      ws.close(1008, 'rate limit');
      return;
    }
    for (const peer of room) {
      if (peer !== ws && peer.readyState === 1) peer.send(data, { binary: true });
    }
  });

  const leave = () => {
    clearInterval(idleTimer);
    room.delete(ws);
    if (room.size === 0 && rooms.get(roomId) === room) rooms.delete(roomId);
  };
  ws.on('close', leave);
  ws.on('error', leave);
}

server.listen(PORT, HOST, () => {
  console.log(`camlink relay listening on ${HOST}:${PORT}`);
});

function shutdown() {
  for (const room of rooms.values()) for (const ws of room) ws.close(1001, 'server shutting down');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
