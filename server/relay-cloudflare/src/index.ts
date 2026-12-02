/**
 * CAMLINK room relay — Cloudflare Workers + Durable Objects implementation.
 *
 * Same wire protocol as server/relay-node:
 *
 *   GET /v1/room/<32 hex chars>   (WebSocket upgrade)
 *     - every binary frame is forwarded verbatim to the other sockets in the room
 *     - the text frame "ping" is answered with "pong" and never forwarded
 *   GET /health                   -> 200 "ok"
 *   GET /v1/ice                   -> optional: short-lived Cloudflare TURN credentials
 *
 * One Durable Object instance exists per room. It uses the WebSocket Hibernation
 * API, so an idle paired session costs nothing while the sockets stay open.
 * The relay only ever sees end-to-end encrypted signaling frames; video never
 * passes through it.
 */
import { DurableObject } from 'cloudflare:workers';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  /** Comma separated list of allowed Origin headers, or "*". */
  ALLOWED_ORIGINS?: string;
  /** Optional Cloudflare Realtime TURN key (set with `wrangler secret put`). */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}

const ROOM_PATTERN = /^\/v1\/room\/([a-f0-9]{32})$/;
const MAX_SOCKETS_PER_ROOM = 6;
const MAX_FRAME_BYTES = 64 * 1024;
const TURN_TTL_SECONDS = 12 * 60 * 60;

function originAllowed(env: Env, origin: string | null): boolean {
  const allowed = (env.ALLOWED_ORIGINS ?? '*')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowed.includes('*')) return true;
  return origin !== null && allowed.includes(origin);
}

function corsHeaders(env: Env, origin: string | null): Record<string, string> {
  const allowAny = (env.ALLOWED_ORIGINS ?? '*').split(',').some((s) => s.trim() === '*');
  return {
    'access-control-allow-origin': allowAny ? '*' : (origin ?? ''),
    'access-control-allow-methods': 'GET, OPTIONS',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

async function iceServers(env: Env): Promise<Response> {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) {
    return Response.json({ error: 'TURN is not configured on this relay' }, { status: 404 });
  }
  const upstream = await fetch(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
    },
  );
  if (!upstream.ok) return Response.json({ error: `TURN provider answered ${upstream.status}` }, { status: 502 });
  // Shape: { iceServers: [{ urls: [...] }, { urls: [...], username, credential }] }
  return new Response(await upstream.text(), {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');

    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response('ok', { headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } });
    }

    if (url.pathname === '/v1/ice') {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(env, origin) });
      if (!originAllowed(env, origin)) return new Response('forbidden', { status: 403 });
      const response = await iceServers(env);
      const headers = new Headers(response.headers);
      for (const [k, v] of Object.entries(corsHeaders(env, origin))) headers.set(k, v);
      return new Response(response.body, { status: response.status, headers });
    }

    const match = ROOM_PATTERN.exec(url.pathname);
    if (!match) return new Response('not found', { status: 404 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('expected a WebSocket upgrade', { status: 426 });
    }
    if (!originAllowed(env, origin)) return new Response('forbidden', { status: 403 });

    const stub = env.ROOMS.get(env.ROOMS.idFromName(match[1]!));
    return stub.fetch(request);
  },
} satisfies ExportedHandler<Env>;

export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keep-alives are answered by the runtime without waking the object.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  override async fetch(): Promise<Response> {
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS_PER_ROOM) {
      return new Response('room is full', { status: 429 });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message === 'string') return;
    if (message.byteLength > MAX_FRAME_BYTES) {
      ws.close(1009, 'frame too large');
      return;
    }
    for (const peer of this.ctx.getWebSockets()) {
      if (peer === ws) continue;
      try {
        peer.send(message);
      } catch {
        /* peer is closing */
      }
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      /* already closed */
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, 'error');
    } catch {
      /* already closed */
    }
  }
}
