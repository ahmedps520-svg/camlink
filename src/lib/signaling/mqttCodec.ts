import { concatBytes, fromUtf8, utf8 } from '../util/bytes';

/**
 * Just enough MQTT 3.1.1 to use a broker as a signaling relay: CONNECT,
 * SUBSCRIBE / UNSUBSCRIBE and QoS 0 PUBLISH, plus keep-alive pings.
 * Hand-written (about 150 lines) instead of pulling in a 300 kB client library.
 */
export const PacketType = {
  CONNECT: 1,
  CONNACK: 2,
  PUBLISH: 3,
  PUBACK: 4,
  SUBSCRIBE: 8,
  SUBACK: 9,
  UNSUBSCRIBE: 10,
  UNSUBACK: 11,
  PINGREQ: 12,
  PINGRESP: 13,
  DISCONNECT: 14,
} as const;

export interface MqttPacket {
  type: number;
  flags: number;
  body: Uint8Array<ArrayBuffer>;
}

function encodeRemainingLength(length: number): Uint8Array<ArrayBuffer> {
  if (length > 268_435_455) throw new Error('MQTT packet too large');
  const out: number[] = [];
  let x = length;
  do {
    let byte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) byte |= 0x80;
    out.push(byte);
  } while (x > 0);
  return new Uint8Array(out);
}

function mqttString(text: string): Uint8Array<ArrayBuffer> {
  const bytes = utf8(text);
  if (bytes.length > 65_535) throw new Error('MQTT string too long');
  return concatBytes(new Uint8Array([bytes.length >> 8, bytes.length & 0xff]), bytes);
}

function packet(type: number, flags: number, body: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  return concatBytes(new Uint8Array([(type << 4) | (flags & 0x0f)]), encodeRemainingLength(body.length), body);
}

export interface MqttCredentials {
  username: string;
  password?: string;
}

export function encodeConnect(
  clientId: string,
  keepAliveSeconds: number,
  credentials?: MqttCredentials,
): Uint8Array<ArrayBuffer> {
  let flags = 0x02; // clean session, no will
  if (credentials) flags |= 0x80;
  if (credentials?.password !== undefined) flags |= 0x40;
  const variableHeader = concatBytes(
    mqttString('MQTT'),
    new Uint8Array([
      4, // protocol level 4 = MQTT 3.1.1
      flags,
      (keepAliveSeconds >> 8) & 0xff,
      keepAliveSeconds & 0xff,
    ]),
  );
  const payload = [mqttString(clientId)];
  if (credentials) payload.push(mqttString(credentials.username));
  if (credentials?.password !== undefined) payload.push(mqttString(credentials.password));
  return packet(PacketType.CONNECT, 0, concatBytes(variableHeader, ...payload));
}

export function encodeSubscribe(packetId: number, topic: string): Uint8Array<ArrayBuffer> {
  const body = concatBytes(new Uint8Array([packetId >> 8, packetId & 0xff]), mqttString(topic), new Uint8Array([0]));
  return packet(PacketType.SUBSCRIBE, 0x02, body);
}

export function encodeUnsubscribe(packetId: number, topic: string): Uint8Array<ArrayBuffer> {
  const body = concatBytes(new Uint8Array([packetId >> 8, packetId & 0xff]), mqttString(topic));
  return packet(PacketType.UNSUBSCRIBE, 0x02, body);
}

/** QoS 0, not retained: the broker forwards it to current subscribers and forgets it. */
export function encodePublish(topic: string, payload: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  return packet(PacketType.PUBLISH, 0, concatBytes(mqttString(topic), payload));
}

export function encodePubAck(packetId: number): Uint8Array<ArrayBuffer> {
  return packet(PacketType.PUBACK, 0, new Uint8Array([packetId >> 8, packetId & 0xff]));
}

export const PINGREQ_PACKET: Uint8Array<ArrayBuffer> = new Uint8Array([PacketType.PINGREQ << 4, 0]);
export const DISCONNECT_PACKET: Uint8Array<ArrayBuffer> = new Uint8Array([PacketType.DISCONNECT << 4, 0]);

export interface PublishMessage {
  topic: string;
  payload: Uint8Array<ArrayBuffer>;
  qos: number;
  packetId: number | null;
}

export function decodePublish(pkt: MqttPacket): PublishMessage {
  const body = pkt.body;
  if (body.length < 2) throw new Error('Truncated PUBLISH');
  const topicLength = (body[0]! << 8) | body[1]!;
  let offset = 2 + topicLength;
  if (offset > body.length) throw new Error('Truncated PUBLISH topic');
  const topic = fromUtf8(body.subarray(2, offset));
  const qos = (pkt.flags >> 1) & 0x03;
  let packetId: number | null = null;
  if (qos > 0) {
    if (offset + 2 > body.length) throw new Error('Truncated PUBLISH packet id');
    packetId = (body[offset]! << 8) | body[offset + 1]!;
    offset += 2;
  }
  return { topic, payload: body.slice(offset), qos, packetId };
}

/**
 * Incremental parser. A WebSocket frame may carry half a packet or several
 * packets, so bytes are buffered until whole packets are available.
 */
export class MqttParser {
  private buffer: Uint8Array<ArrayBuffer> = new Uint8Array(0);

  push(chunk: Uint8Array<ArrayBuffer>): MqttPacket[] {
    this.buffer = this.buffer.length === 0 ? chunk : concatBytes(this.buffer, chunk);
    const packets: MqttPacket[] = [];
    let offset = 0;
    for (;;) {
      if (this.buffer.length - offset < 2) break;
      const first = this.buffer[offset]!;
      let multiplier = 1;
      let remaining = 0;
      let cursor = offset + 1;
      let complete = false;
      for (let i = 0; i < 4; i++) {
        if (cursor >= this.buffer.length) break;
        const byte = this.buffer[cursor++]!;
        remaining += (byte & 0x7f) * multiplier;
        multiplier *= 128;
        if ((byte & 0x80) === 0) {
          complete = true;
          break;
        }
        if (i === 3) throw new Error('Malformed MQTT remaining length');
      }
      if (!complete) break;
      if (this.buffer.length - cursor < remaining) break;
      packets.push({ type: first >> 4, flags: first & 0x0f, body: this.buffer.slice(cursor, cursor + remaining) });
      offset = cursor + remaining;
    }
    this.buffer = offset === 0 ? this.buffer : this.buffer.slice(offset);
    return packets;
  }

  reset(): void {
    this.buffer = new Uint8Array(0);
  }
}
