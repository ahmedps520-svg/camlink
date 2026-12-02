import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Aedes } from 'aedes';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer, createWebSocketStream } from 'ws';
import { derivePairingKeys } from '../../src/lib/signaling/crypto';
import { RelayPool } from '../../src/lib/signaling/relayPool';
import { parseRelayConfig } from '../../src/lib/signaling/relayConfig';
import { DeliveryError, SecureChannel, type IncomingMessage } from '../../src/lib/signaling/secureChannel';
import { randomBytes } from '../../src/lib/util/bytes';
import { sleep } from '../../src/lib/util/misc';

/**
 * End-to-end test of the signaling stack against real servers running in this
 * process: an MQTT 3.1.1 broker (aedes) reached over WebSocket, and the Node
 * room relay from server/relay-node.
 */

let mqttServer: Server;
let broker: Aedes;
let mqttUrl: string;
let relayProc: ChildProcess;
let relayUrl: string;

async function startMqttBroker(): Promise<void> {
  broker = await Aedes.createBroker();
  mqttServer = createServer();
  const wss = new WebSocketServer({ server: mqttServer });
  wss.on('connection', (socket, req) => {
    broker.handle(createWebSocketStream(socket), req);
  });
  await new Promise<void>((resolve) => mqttServer.listen(0, '127.0.0.1', resolve));
  mqttUrl = `ws://127.0.0.1:${(mqttServer.address() as AddressInfo).port}/mqtt`;
}

async function startRelay(): Promise<void> {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const script = fileURLToPath(new URL('../../server/relay-node/server.mjs', import.meta.url));
  relayProc = spawn(process.execPath, [script], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    relayProc.stdout!.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('listening')) resolve();
    });
    relayProc.on('exit', (code) => reject(new Error(`relay exited early (${code})`)));
  });
  relayUrl = `ws://127.0.0.1:${port}`;
}

beforeAll(async () => {
  await Promise.all([startMqttBroker(), startRelay()]);
});

afterAll(async () => {
  relayProc?.kill();
  await new Promise<void>((resolve) => broker.close(() => resolve()));
  await new Promise<void>((resolve) => mqttServer.close(() => resolve()));
});

function nextMessage(channel: SecureChannel, type: string, timeoutMs = 5000): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`timed out waiting for "${type}"`));
    }, timeoutMs);
    const off = channel.events.on('message', (msg) => {
      if (msg.type !== type) return;
      clearTimeout(timer);
      off();
      resolve(msg);
    });
  });
}

async function makePair(config: string) {
  const keys = await derivePairingKeys(randomBytes(16));
  const monitorPool = new RelayPool(parseRelayConfig(config));
  const cameraPool = new RelayPool(parseRelayConfig(config));
  monitorPool.start();
  cameraPool.start();
  const monitor = new SecureChannel(monitorPool, keys.channel, keys.key, 'm');
  const camera = new SecureChannel(cameraPool, keys.channel, keys.key, 'c');
  monitor.open();
  camera.open();
  const dispose = () => {
    monitor.close();
    camera.close();
    monitorPool.stop();
    cameraPool.stop();
  };
  return { keys, monitorPool, cameraPool, monitor, camera, dispose };
}

describe.each([
  ['mqtt broker', () => `mqtt:${mqttUrl}`],
  ['room relay', () => `relay:${relayUrl}`],
  ['both relays at once', () => `mqtt:${mqttUrl},relay:${relayUrl}`],
])('secure channel over %s', (_name, config) => {
  it('delivers acknowledged messages in both directions exactly once', async () => {
    const { monitor, camera, monitorPool, dispose } = await makePair(config());
    try {
      const received: IncomingMessage[] = [];
      monitor.events.on('message', (m) => received.push(m));

      const gotJoin = nextMessage(monitor, 'join');
      await camera.send('join', { hello: 'monitor', big: 'x'.repeat(6000) });
      expect((await gotJoin).body).toMatchObject({ hello: 'monitor' });

      const gotOffer = nextMessage(camera, 'offer');
      await monitor.send('offer', { sdp: 'v=0' });
      expect((await gotOffer).body).toEqual({ sdp: 'v=0' });

      // With two relays every frame arrives twice; the channel must hide that.
      await sleep(150);
      expect(received.filter((m) => m.type === 'join')).toHaveLength(1);
      expect(monitorPool.openCount()).toBe(monitorPool.transports.length);
    } finally {
      dispose();
    }
  });

  it('retransmits until the peer comes online', async () => {
    const keys = await derivePairingKeys(randomBytes(16));
    const cameraPool = new RelayPool(parseRelayConfig(config()));
    cameraPool.start();
    const camera = new SecureChannel(cameraPool, keys.channel, keys.key, 'c');
    camera.open();
    const sent = camera.send('join', { n: 1 });

    await sleep(900); // nobody is listening yet
    const monitorPool = new RelayPool(parseRelayConfig(config()));
    monitorPool.start();
    const monitor = new SecureChannel(monitorPool, keys.channel, keys.key, 'm');
    const got = nextMessage(monitor, 'join');
    monitor.open();
    try {
      expect((await got).body).toEqual({ n: 1 });
      await sent;
    } finally {
      monitor.close();
      camera.close();
      monitorPool.stop();
      cameraPool.stop();
    }
  });
});

describe('secure channel security and failure handling', () => {
  it('ignores frames encrypted with another key and frames from another channel', async () => {
    const config = `relay:${relayUrl}`;
    const { keys, monitor, cameraPool, dispose } = await makePair(config);
    try {
      const got: IncomingMessage[] = [];
      monitor.events.on('message', (m) => got.push(m));

      const strangerKeys = await derivePairingKeys(randomBytes(16));
      // Same room on the relay, but the stranger does not know the pairing secret.
      const stranger = new SecureChannel(cameraPool, keys.channel, strangerKeys.key, 'c');
      stranger.open();
      await expect(stranger.send('join', { evil: true })).rejects.toBeInstanceOf(DeliveryError);
      expect(got).toHaveLength(0);
      expect(monitor.rejectedFrames).toBeGreaterThan(0);
      stranger.close();
    } finally {
      dispose();
    }
  }, 30_000);

  it('fails with a DeliveryError when no relay is reachable', async () => {
    const keys = await derivePairingKeys(randomBytes(16));
    const pool = new RelayPool(parseRelayConfig('relay:ws://127.0.0.1:9'));
    pool.start();
    const channel = new SecureChannel(pool, keys.channel, keys.key, 'c');
    channel.open();
    try {
      await expect(channel.send('join')).rejects.toBeInstanceOf(DeliveryError);
      expect(pool.openCount()).toBe(0);
      expect(pool.status()[0]!.error).toBeTruthy();
    } finally {
      channel.close();
      pool.stop();
    }
  }, 30_000);

  it('reconnects after the relay drops the connection', async () => {
    const { monitor, camera, cameraPool, dispose } = await makePair(`mqtt:${mqttUrl}`);
    try {
      const first = nextMessage(monitor, 'one');
      await camera.send('one');
      await first;

      // Kick every client off the broker.
      for (const client of Object.values((broker as unknown as { clients: Record<string, { close(): void }> }).clients)) {
        client.close();
      }
      await sleep(50);
      expect(cameraPool.openCount()).toBe(0);

      const second = nextMessage(monitor, 'two', 10_000);
      await camera.send('two'); // retransmitted until both sides are back
      await second;
      expect(cameraPool.openCount()).toBe(1);
    } finally {
      dispose();
    }
  }, 30_000);
});
