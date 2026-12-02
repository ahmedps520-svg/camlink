import { describe, expect, it } from 'vitest';
import { fromBase64Url, randomBytes, toBase64Url, toHex, utf8 } from '../../src/lib/util/bytes';
import {
  derivePairingKeys,
  deriveSessionSecrets,
  ecdhSharedSecret,
  generateEcdhIdentity,
  importAesKey,
  keyId,
  seal,
  unseal,
} from '../../src/lib/signaling/crypto';
import {
  MqttParser,
  PacketType,
  decodePublish,
  encodeConnect,
  encodePublish,
  encodeSubscribe,
} from '../../src/lib/signaling/mqttCodec';
import {
  PairingError,
  assertNotExpired,
  buildPairingUrl,
  decodeTicket,
  encodeTicket,
  extractPairingToken,
} from '../../src/lib/signaling/pairing';
import { BUILT_IN_RELAYS, formatRelayConfig, parseRelayConfig } from '../../src/lib/signaling/relayConfig';
import { concatBytes } from '../../src/lib/util/bytes';

describe('bytes', () => {
  it('round-trips base64url for every length', () => {
    for (let n = 0; n < 70; n++) {
      const bytes = randomBytes(n);
      const text = toBase64Url(bytes);
      expect(text).toMatch(/^[A-Za-z0-9_-]*$/);
      expect(toHex(fromBase64Url(text))).toBe(toHex(bytes));
    }
  });

  it('matches the platform encoder', () => {
    const bytes = randomBytes(64);
    const reference = Buffer.from(bytes).toString('base64url');
    expect(toBase64Url(bytes)).toBe(reference);
    expect(toHex(fromBase64Url(Buffer.from(bytes).toString('base64')))).toBe(toHex(bytes));
  });

  it('rejects garbage', () => {
    expect(() => fromBase64Url('a')).toThrow();
    expect(() => fromBase64Url('ab*d')).toThrow();
  });
});

describe('pairing ticket', () => {
  const ticket = {
    version: 1,
    secret: randomBytes(16),
    expiresAt: Math.floor(Date.now() / 1000) + 180,
    monitorKeyId: randomBytes(8),
  };

  it('round-trips', () => {
    const token = encodeTicket(ticket);
    expect(token).toHaveLength(39);
    const back = decodeTicket(token);
    expect(toHex(back.secret)).toBe(toHex(ticket.secret));
    expect(toHex(back.monitorKeyId)).toBe(toHex(ticket.monitorKeyId));
    expect(back.expiresAt).toBe(ticket.expiresAt);
    expect(back.relays).toBeUndefined();
  });

  it('carries a relay override', () => {
    const relays = 'relay:wss://signal.example.dev';
    expect(decodeTicket(encodeTicket({ ...ticket, relays })).relays).toBe(relays);
  });

  it('extracts the token from a URL, a bare token, and ignores other QR codes', () => {
    const token = encodeTicket(ticket);
    const url = buildPairingUrl(token, 'https://someone.github.io/camlink/');
    expect(url).toBe(`https://someone.github.io/camlink/#/camera?p=${token}`);
    expect(extractPairingToken(url)).toBe(token);
    expect(extractPairingToken(`  ${token}\n`)).toBe(token);
    expect(extractPairingToken('https://example.com/menu.pdf')).toBeNull();
    expect(extractPairingToken('WIFI:S:studio;T:WPA;P:hunter2;;')).toBeNull();
    expect(extractPairingToken('')).toBeNull();
  });

  it('rejects malformed, foreign-version and expired tickets', () => {
    expect(() => decodeTicket('!!!')).toThrow(PairingError);
    expect(() => decodeTicket(toBase64Url(randomBytes(10)))).toThrow(/not a CAMLINK/);
    const wrongVersion = fromBase64Url(encodeTicket(ticket));
    wrongVersion[0] = 9;
    expect(() => decodeTicket(toBase64Url(wrongVersion))).toThrow(/different CAMLINK version/);
    const old = { ...ticket, expiresAt: Math.floor(Date.now() / 1000) - 600 };
    expect(() => assertNotExpired(old)).toThrow(/expired/);
    expect(() => assertNotExpired(ticket)).not.toThrow();
    // Small clock differences between the two devices are tolerated.
    expect(() => assertNotExpired({ ...ticket, expiresAt: Math.floor(Date.now() / 1000) - 30 })).not.toThrow();
  });
});

describe('crypto', () => {
  it('seals and unseals, and rejects tampering and wrong AAD', async () => {
    const key = await importAesKey(randomBytes(32));
    const aad = utf8('camlink/1|chan|m');
    const sealed = await seal(key, utf8('hello'), aad);
    expect(new TextDecoder().decode(await unseal(key, sealed, aad))).toBe('hello');

    const tampered = sealed.slice();
    tampered[tampered.length - 1]! ^= 1;
    await expect(unseal(key, tampered, aad)).rejects.toThrow();
    await expect(unseal(key, sealed, utf8('camlink/1|chan|c'))).rejects.toThrow();
    await expect(unseal(await importAesKey(randomBytes(32)), sealed, aad)).rejects.toThrow();
  });

  it('derives stable, distinct pairing material from the secret', async () => {
    const secret = randomBytes(16);
    const a = await derivePairingKeys(secret);
    const b = await derivePairingKeys(secret);
    const other = await derivePairingKeys(randomBytes(16));
    expect(a.channel).toMatch(/^[a-f0-9]{32}$/);
    expect(a.channel).toBe(b.channel);
    expect(a.channel).not.toBe(other.channel);
    expect(a.channel).not.toContain(toHex(secret).slice(0, 8));
  });

  it('both sides agree on the session keys; an eavesdropper with the QR secret does not', async () => {
    const secret = randomBytes(16);
    const camera = await generateEcdhIdentity();
    const monitor = await generateEcdhIdentity();
    expect(camera.publicRaw).toHaveLength(65);
    expect(await keyId(monitor.publicRaw)).toHaveLength(8);

    const camSide = await deriveSessionSecrets(
      await ecdhSharedSecret(camera.privateKey, monitor.publicRaw),
      secret,
      camera.publicRaw,
      monitor.publicRaw,
    );
    const monSide = await deriveSessionSecrets(
      await ecdhSharedSecret(monitor.privateKey, camera.publicRaw),
      secret,
      camera.publicRaw,
      monitor.publicRaw,
    );
    expect(toHex(camSide.keyRaw)).toBe(toHex(monSide.keyRaw));
    expect(camSide.channel).toBe(monSide.channel);

    const eve = await generateEcdhIdentity();
    const eveSide = await deriveSessionSecrets(
      await ecdhSharedSecret(eve.privateKey, monitor.publicRaw),
      secret,
      camera.publicRaw,
      monitor.publicRaw,
    );
    expect(toHex(eveSide.keyRaw)).not.toBe(toHex(monSide.keyRaw));
    expect(eveSide.channel).not.toBe(monSide.channel);
  });
});

describe('mqtt codec', () => {
  it('encodes CONNECT for MQTT 3.1.1 with a clean session', () => {
    const pkt = encodeConnect('cl-test', 45);
    expect(pkt[0]).toBe(0x10);
    expect(pkt[1]).toBe(pkt.length - 2);
    expect(new TextDecoder().decode(pkt.subarray(4, 8))).toBe('MQTT');
    expect(pkt[8]).toBe(4);
    expect(pkt[9]).toBe(0x02);
    expect((pkt[10]! << 8) | pkt[11]!).toBe(45);
  });

  it('adds user name and password to CONNECT when the broker needs them', () => {
    const pkt = encodeConnect('cl-test', 45, { username: 'public', password: 'secret' });
    expect(pkt[9]).toBe(0x02 | 0x80 | 0x40);
    const text = new TextDecoder().decode(pkt);
    expect(text).toContain('cl-test');
    expect(text.indexOf('public')).toBeGreaterThan(text.indexOf('cl-test'));
    expect(text.indexOf('secret')).toBeGreaterThan(text.indexOf('public'));
    expect(pkt[1]).toBe(pkt.length - 2);
  });

  it('encodes SUBSCRIBE with the reserved flag bits', () => {
    const pkt = encodeSubscribe(7, 'camlink/1/abc');
    expect(pkt[0]).toBe(0x82);
    expect((pkt[2]! << 8) | pkt[3]!).toBe(7);
    expect(pkt[pkt.length - 1]).toBe(0);
  });

  it('round-trips PUBLISH, including payloads that need a multi-byte length', () => {
    for (const size of [0, 1, 100, 127, 128, 5000, 20000]) {
      const payload = randomBytes(Math.min(size, 65536));
      const packets = new MqttParser().push(encodePublish('camlink/1/topic', payload));
      expect(packets).toHaveLength(1);
      expect(packets[0]!.type).toBe(PacketType.PUBLISH);
      const msg = decodePublish(packets[0]!);
      expect(msg.topic).toBe('camlink/1/topic');
      expect(msg.qos).toBe(0);
      expect(toHex(msg.payload)).toBe(toHex(payload));
    }
  });

  it('reassembles packets split or merged across WebSocket frames', () => {
    const a = encodePublish('t/a', utf8('first'));
    const b = encodePublish('t/b', randomBytes(300));
    const c = encodePublish('t/c', utf8('third'));
    const stream = concatBytes(a, b, c);
    for (const chunkSize of [1, 2, 3, 7, 64, stream.length]) {
      const parser = new MqttParser();
      const out = [];
      for (let i = 0; i < stream.length; i += chunkSize) out.push(...parser.push(stream.slice(i, i + chunkSize)));
      expect(out.map((p) => decodePublish(p).topic)).toEqual(['t/a', 't/b', 't/c']);
    }
  });

  it('skips the packet id of a QoS 1 PUBLISH', () => {
    const topic = utf8('t/q');
    const body = concatBytes(new Uint8Array([0, topic.length]), topic, new Uint8Array([0x12, 0x34]), utf8('data'));
    const msg = decodePublish({ type: PacketType.PUBLISH, flags: 0x02, body });
    expect(msg.qos).toBe(1);
    expect(msg.packetId).toBe(0x1234);
    expect(new TextDecoder().decode(msg.payload)).toBe('data');
  });
});

describe('relay config', () => {
  it('parses the built-in list', () => {
    const specs = parseRelayConfig(BUILT_IN_RELAYS);
    expect(specs.length).toBeGreaterThanOrEqual(3);
    expect(specs.every((s) => s.kind === 'mqtt' && s.url.startsWith('wss://'))).toBe(true);
    // Independent operators, and at least one on port 443 for networks that block unusual ports.
    expect(new Set(specs.map((s) => new URL(s.url).hostname)).size).toBe(specs.length);
    expect(specs.some((s) => new URL(s.url).port === '')).toBe(true);
  });

  it('moves MQTT credentials out of the URL, because browsers reject them in WebSocket URLs', () => {
    const [spec] = parseRelayConfig('mqtt:wss://public:public@public.cloud.shiftr.io');
    expect(spec).toEqual({ kind: 'mqtt', url: 'wss://public.cloud.shiftr.io/', username: 'public', password: 'public' });
    expect(parseRelayConfig(formatRelayConfig([spec!]))).toEqual([spec]);
  });

  it('parses mixed lists, de-duplicates and round-trips', () => {
    const specs = parseRelayConfig(
      'relay:wss://signal.example.dev/, mqtt:wss://b.example:8884/mqtt\nrelay:wss://signal.example.dev',
    );
    expect(specs).toEqual([
      { kind: 'room', url: 'wss://signal.example.dev' },
      { kind: 'mqtt', url: 'wss://b.example:8884/mqtt' },
    ]);
    expect(parseRelayConfig(formatRelayConfig(specs))).toEqual(specs);
  });

  it('rejects anything that is not a WebSocket relay', () => {
    expect(() => parseRelayConfig('https://example.com')).toThrow(/Unrecognised relay/);
    expect(() => parseRelayConfig('mqtt:https://example.com')).toThrow(/Unrecognised relay/);
  });
});
