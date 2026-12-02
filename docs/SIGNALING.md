# Signaling relays and TURN

GitHub Pages serves files and cannot run a server. Two devices still need a way to exchange a short handshake before they can connect directly, so CAMLINK uses **relays** for that. This page covers what the relays do, what the app uses by default, and how to run your own.

Video never goes through a relay. A relay carries about ten small encrypted messages when the devices pair, and a few more when a dropped link is re-established.

## What a relay sees

Nothing useful. Every message is sealed with AES-256-GCM using keys only the two devices hold, and the channel names are hashes. A relay can drop or delay messages. It cannot read them, change them, or get into the video path. See [ARCHITECTURE.md](ARCHITECTURE.md#pairing).

## The default: public MQTT brokers

With no configuration the app uses four free public MQTT brokers at once:

| Broker | Address |
| --- | --- |
| EMQX | `wss://broker.emqx.io:8084/mqtt` |
| HiveMQ | `wss://broker.hivemq.com:8884/mqtt` |
| Mosquitto | `wss://test.mosquitto.org:8081/` |
| shiftr.io | `wss://public.cloud.shiftr.io/` (port 443) |

Each message goes to all four and is de-duplicated on arrival, so pairing works as long as one broker is reachable from both devices. The shiftr.io broker is on port 443, which gets through networks that block unusual ports.

**Know what you are relying on.** Their operators publish these brokers for testing, with no availability promise. HiveMQ's terms say its broker must not be used in production. They are a zero-setup way to try CAMLINK, and using four of them spreads the risk, but they can be slow, rate-limited or down. The monitor's pairing screen shows how many are online.

These addresses came from each operator's documentation in December 2026. What was tested:

- **shiftr.io** (port 443): two browsers paired through it and streamed, with no other relay available.
- **EMQX, HiveMQ, Mosquitto**: not tested. They use ports the build environment blocks.
- The MQTT client itself is tested against a real MQTT broker in the test suite.

To see which ones work from your own network, run `npm run build` and then `npm run test:public-relays`. It pairs two browsers through the built-in relays and prints the state of each.

For anything you depend on, run your own relay. It takes about five minutes and can be free.

## Option 1: Cloudflare Workers (recommended, free)

The relay in `server/relay-cloudflare` runs on the Workers Free plan. It uses one Durable Object per pairing with WebSocket hibernation, so idle sessions cost nothing.

```bash
cd server/relay-cloudflare
npm install
npx wrangler login
npx wrangler deploy
```

Wrangler prints the address, for example `https://camlink-relay.your-name.workers.dev`. Check it:

```bash
node ../probe.mjs wss://camlink-relay.your-name.workers.dev
```

All nine checks should pass. Then restrict it to your site: in `wrangler.jsonc` set `ALLOWED_ORIGINS` to your Pages origin (for example `https://your-name.github.io`) and deploy again.

Tell CAMLINK to use it with **either**:

- a repository variable, so it is built in for everyone who opens your site: in GitHub go to Settings → Secrets and variables → Actions → **Variables**, add `VITE_SIGNALING_RELAYS` with the value `relay:wss://camlink-relay.your-name.workers.dev`, then re-run the deploy workflow; or
- the app itself, on the monitor only: Monitor → Settings → Signaling relays. The camera learns the relay list from the pairing code, so the phone needs no configuration.

## Option 2: Node.js

`server/relay-node/server.mjs` is the same relay as a single file. It needs Node 20 or later and the `ws` package.

```bash
cd server/relay-node
npm install
PORT=8787 node server.mjs
```

Or with Docker:

```bash
docker build -t camlink-relay server/relay-node
docker run -p 8787:8787 -e ALLOWED_ORIGINS=https://your-name.github.io camlink-relay
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | Listening port |
| `HOST` | `0.0.0.0` | Listening address |
| `ALLOWED_ORIGINS` | `*` | Comma-separated list of page origins allowed to connect |

Browsers on an `https://` page can only open `wss://` connections, so put the relay behind TLS: a reverse proxy such as Caddy or nginx, or a host that terminates TLS for you (Render, Fly.io, Railway). On hosts that put idle services to sleep, the first pairing after a quiet period waits for the service to wake.

Then configure CAMLINK with `relay:wss://your-host`.

## Option 3: your own MQTT broker

Any MQTT 3.1.1 broker with a secure WebSocket listener works: `mqtt:wss://broker.example.com:8884/mqtt`. A user name and password can be given in the address, `mqtt:wss://user:pass@broker.example.com/`; they are sent in the MQTT handshake, not in the WebSocket URL.

## Using several relays

Entries are separated by commas, in the variable or one per line in Settings. Mixing kinds is fine:

```
relay:wss://camlink-relay.your-name.workers.dev,mqtt:wss://broker.emqx.io:8084/mqtt
```

## The relay protocol

Small enough to reimplement anywhere:

- `GET /v1/room/<32 lowercase hex characters>` upgrades to a WebSocket.
- Every binary frame is forwarded unchanged to the other sockets in the same room, and not echoed to the sender.
- The text frame `ping` is answered with `pong` and is not forwarded.
- `GET /health` answers `ok`.
- Rooms are capped at six sockets and frames at 64 kB.

`node server/probe.mjs <address>` checks all of this against a running relay.

## TURN: when a direct connection is impossible

WebRTC connects directly whenever the two devices can reach each other, which covers a shared Wi-Fi network, a shared wired network and most hotspot setups. It cannot when both devices are behind networks that block incoming traffic and they are not on the same network, or on Wi-Fi with client isolation. A **TURN server** relays the video in that case.

By default CAMLINK configures STUN only (Cloudflare's and Google's public servers), so there is no relay fallback. When a direct path cannot be found, the monitor says so and suggests putting both devices on one network.

With TURN the video itself passes through that server. Expect more delay, and the server's bandwidth is used. The HUD shows `RELAY` when this is happening.

### Adding a TURN server

Three ways, in order of precedence:

1. **In the app** (monitor): Settings → TURN relay. Enter the address, user name and credential. They are sent to the camera inside the encrypted handshake.
2. **Short-lived credentials from an endpoint**: set the repository variable `VITE_TURN_CREDENTIALS_URL` to an address that returns `{ "iceServers": [...] }`.
3. **Static configuration**: set `VITE_ICE_SERVERS` to a JSON array of ICE servers. Anything in a static site is public, so only use this with credentials you are willing to publish.

### Cloudflare TURN through the relay worker

The Cloudflare relay can mint short-lived TURN credentials, which keeps the TURN secret off the static site. Cloudflare's TURN service has a free tier of 1,000 GB.

1. In the Cloudflare dashboard, under Realtime → TURN, create a TURN key. Note the key id and the API token.
2. Store them on the worker:
   ```bash
   cd server/relay-cloudflare
   npx wrangler secret put TURN_KEY_ID
   npx wrangler secret put TURN_KEY_API_TOKEN
   ```
3. Set the repository variable `VITE_TURN_CREDENTIALS_URL` to `https://camlink-relay.your-name.workers.dev/v1/ice` and re-run the deploy workflow.

Set `ALLOWED_ORIGINS` on the worker before doing this, so that only your site can request credentials.

To confirm TURN works, turn on **Relay only** in Settings. The connection then succeeds only through the TURN server.
