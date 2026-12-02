# Architecture

CAMLINK is a static web app. The same build runs on both devices; one takes the **monitor** role and the other the **camera** role.

```
        iPad (monitor)                                         iPhone (camera)
┌───────────────────────────┐                          ┌───────────────────────────┐
│  shows QR code            │   1. phone scans the QR   │  scans QR                 │
│                           │ <──────────────────────── │                           │
│                           │                           │                           │
│  MonitorSession           │   2. encrypted handshake  │  CameraSession            │
│   ├─ RelayPool ───────────┼──── signaling relays ─────┼── RelayPool               │
│   ├─ SecureChannel        │      (ciphertext only)    │   ├─ SecureChannel        │
│   └─ RTCPeerConnection    │                           │   └─ RTCPeerConnection    │
│        ▲                  │   3. video, peer to peer  │        ▲                  │
│        └──────────────────┼═══════════════════════════┼────────┘                  │
│                           │   WebRTC: SRTP over UDP   │                           │
│  <video> + assist tools   │   + control data channel  │  camera track             │
└───────────────────────────┘                          └───────────────────────────┘
```

Three things are kept strictly apart:

1. **Hosting.** GitHub Pages serves files and nothing else. It never sees a pairing code, a key, or a frame.
2. **Signaling.** A few kilobytes of encrypted handshake travel through relays so the devices can find each other.
3. **Media.** Video goes directly from one device to the other. No server is in the path unless you configure a TURN relay and a direct path is impossible.

## Layout

```
src/
  lib/
    signaling/   pairing ticket, key schedule, relay transports, encrypted channel
    rtc/         session state machines, codecs, SDP, statistics, quality, latency
    camera/      capture controller, QR scan loop, format preferences
    monitor/     WebGL assist overlays, histogram, recorder
    platform/    device detection, wake lock, fullscreen, orientation, battery
    util/        small shared helpers
  screens/       monitor, camera, home, shared sheets
  ui/            buttons, sheets, icons
  app/           hash router, hooks, service-worker registration
server/
  relay-node/        signaling relay for Node.js
  relay-cloudflare/  the same relay for Cloudflare Workers
  probe.mjs          checks that a relay speaks the protocol
tests/
  unit/          logic, plus signaling against a real MQTT broker and relay
  e2e/           two real browsers, real WebRTC
```

The `lib/` code has no React in it. Each session and the camera controller own a small observable store; the screens subscribe to it.

## Pairing

The monitor creates a **pairing ticket** and draws it as a QR code:

| Bytes | Content |
| --- | --- |
| 1 | version |
| 16 | random pairing secret |
| 4 | expiry time |
| 8 | key id: the first 8 bytes of SHA-256 of the monitor's ephemeral public key |
| rest | the relay list, only when it differs from the one built into the app |

It is encoded as a link, `https://…/#/camera?p=<ticket>`. The ticket sits in the URL fragment, which browsers never send to a server. The link form means the iPhone's own Camera app can scan it too.

```
camera                                relays                               monitor
  │                                                                           │
  │  join { camera id, camera public key }      [encrypted: pairing key]      │
  │ ─────────────────────────────────────────────────────────────────────────>│
  │                                                                           │  first camera wins
  │  welcome { monitor public key }             [encrypted: pairing key]      │
  │ <─────────────────────────────────────────────────────────────────────────│
  │  check: key id of that public key                                         │
  │         equals the key id in the QR code                                  │
  │                                                                           │
  │        both derive session keys from ECDH + pairing secret                │
  │        and move to a new channel; the pairing channel is closed           │
  │                                                                           │
  │  ready { codecs }                           [encrypted: session key]      │
  │ ─────────────────────────────────────────────────────────────────────────>│
  │  offer { SDP, ICE servers }                                               │
  │ <─────────────────────────────────────────────────────────────────────────│
  │  answer { SDP }, ice { candidates } both ways                             │
  │ <════════════════════════════════════════════════════════════════════════>│
  │                                                                           │
  │                    video and control data, peer to peer                   │
```

### Keys

All cryptography is the browser's Web Crypto: HKDF-SHA-256, AES-256-GCM, ECDH P-256.

- **Pairing key and channel name** are derived from the pairing secret with HKDF. The channel name is a hash, so a relay learns nothing from it.
- **Session key and channel name** are derived from an ephemeral ECDH exchange, salted with the pairing secret and bound to both public keys.

What that buys:

- **Relays cannot read or forge anything.** Every frame is AES-GCM sealed, with the channel name and the sender's role as authenticated data. A relay cannot move a message to another channel or reflect a device's own message back at it.
- **A relay cannot sit in the middle of the video.** The WebRTC DTLS fingerprints travel inside the sealed handshake, so the media connection is authenticated end to end.
- **Whoever answers must be the monitor that showed the code.** The QR code pins the monitor's public key. Someone who photographed the code cannot pose as the monitor.
- **A used code is dead.** After pairing, session keys come from private keys that never left the devices. Photographing the QR code afterwards reveals nothing, and the pairing channel is no longer listened to.
- **One camera per session.** The first camera to join is bound to the session. Anyone else is refused.

### Expiry

| What | Lifetime |
| --- | --- |
| Pairing code | 3 minutes. It is replaced 15 seconds before it expires, and the old one keeps working for 20 seconds so a scan in progress is not wasted |
| Pairing code after "New code", "Re-pair" or disconnect | Invalid at once |
| Paired session | 12 hours, then both devices must pair again |
| Stored session after a reload | Resumed only if it was live in the last 15 minutes |

A paired session is stored in the browser so that a page reload does not force re-pairing. iOS discards background pages freely, so this matters. The stored key is erased on disconnect and on expiry.

## Signaling

`RelayPool` connects to every configured relay at once. Each message is published to all of them and de-duplicated on arrival. Signaling works as long as one relay is reachable from both devices.

`SecureChannel` sits on top and provides what untrusted relays do not:

- encryption and authentication of every frame
- acknowledgement and retransmission (a message is re-sent for about 20 seconds before delivery is reported as failed)
- de-duplication by message id

Relays may delay or reorder messages, so the session protocol does not rely on order. Every peer connection has a **generation** number and every offer a sequence number. Anything from an older generation is ignored, and ICE candidates that arrive before their offer are held until it is applied.

Two transports implement the relay interface:

- **MQTT 3.1.1 over WebSocket**: a 150-line client written for this app, used with public brokers or your own.
- **Room relay**: one WebSocket per channel; the server forwards every binary frame to the other sockets in the room. Implemented for Node.js and for Cloudflare Workers.

See [SIGNALING.md](SIGNALING.md) for deployment.

## The video connection

The monitor is always the WebRTC offerer. That puts one side in charge of restarts and removes any chance of both sides offering at once.

**Monitor.** It creates a receive-only video transceiver and a control data channel, and orders its receive codecs so that the camera's preferred codec is first. The sender uses the first codec of the negotiated list, so this is what selects the codec. The `<video>` element shows the receiver's track directly.

**Camera.** It answers, attaches the camera track, and configures the encoder for quality:

| Setting | Why |
| --- | --- |
| `maxBitrate` sized to the format | WebRTC otherwise caps every stream at about 2.5 Mbit/s |
| `x-google-start-bitrate` on the remote description | Starts near the target instead of at 300 kbit/s, so the first seconds are not soft |
| `scaleResolutionDownBy: 1` | Never scale down by default |
| `degradationPreference: maintain-resolution` and `contentHint: detail` | Under pressure, drop frames before detail. The user can choose the reverse |
| Video only, no audio track | No audio/video sync buffering, no microphone prompt |

The bitrate ceiling is a budget of about 0.26 bit per pixel per frame for H.264 at 30 fps, scaled down for more efficient codecs:

| Format | H.264 | HEVC |
| --- | --- | --- |
| 1080p30 | about 16 Mbit/s | about 11 Mbit/s |
| 1440×1080 at 60 | about 21 Mbit/s | about 14 Mbit/s |
| 4K30 | about 49 Mbit/s | about 32 Mbit/s |

It is a ceiling. Congestion control still lowers the rate when the network cannot carry it, and the app reports that.

Changing resolution, frame rate or lens uses `applyConstraints` and `replaceTrack`, so the connection is not renegotiated. Changing the codec does renegotiate, which interrupts the picture for about a second. On "Auto" the codec follows the format (H.264 up to 1080p, HEVC above it), so moving across that line renegotiates once. The streaming format is decided before pairing, so a session normally starts on the right codec.

### Control channel

A pre-negotiated data channel carries JSON once the link is up:

- camera to monitor, once a second: what is captured, what is sent, bitrate, codec, the encoder's limiting factor, battery, whether the app is in front
- monitor to camera, once a second: what is received, loss, jitter, latency, whether it is recording
- monitor to camera: remote-control commands, each acknowledged

## Never lowering quality silently

The app distinguishes three things and shows all of them:

1. **Requested**: the format the user chose.
2. **Captured**: what the camera delivers, read back from the track.
3. **Sent and received**: what the encoder produces and the decoder shows, from WebRTC statistics.

Whenever they differ, an alert says what and why, with the numbers: for example "Sending 1280×720 instead of the captured 1920×1080: the network cannot carry more." The reason comes from the encoder's own report (`qualityLimitationReason`).

The format is changed automatically in exactly one case: the encoder produces no frames at all for seven seconds at a size above 1080p. The app then falls back to 1080p and says so, because the alternative is a black screen. If the encoder is merely slow, the app reports the real frame rate and offers the next size down.

## Recovery

| Event | Response |
| --- | --- |
| Link interrupted for under 2.5 s | Nothing; WebRTC recovers by itself |
| Still down after 2.5 s, or failed | ICE restart on the existing connection, twice |
| Restarts fail | The connection is rebuilt from scratch, with back-off up to 8 s, for as long as the session lasts |
| Connection up, camera sending, nothing decoding for 4 s | Request a keyframe; after 12 s rebuild the connection |
| A relay drops | Reconnect with back-off; the others carry on |
| The camera page reloads | It resumes the stored session and asks the monitor for a new connection |
| The monitor page reloads | It resumes the stored session and asks the camera to start again |
| The camera app goes to the background | The camera says so before iOS suspends it; the monitor shows "Camera paused" |

Signaling and media use different paths. Once paired, the video keeps running through a signaling outage; signaling is only needed again to re-establish a link that dropped.

## Measurements

**Latency.** A web page cannot read glass-to-glass latency directly, so the app reports the best figure available and labels which kind it is:

- *Measured*: `requestVideoFrameCallback` gives each displayed frame's capture time, derived from RTCP sender reports. This covers encode, network, buffering, decode and render queueing.
- *Estimated*: the sum of stages measured one by one: encode time reported by the camera, half the round-trip time, jitter-buffer delay and decode time.

A measured value is used only if it agrees with the estimate. Neither includes the sensor's readout or the display's refresh, about one frame each.

**Link quality.** The signal bars combine packet loss, round-trip time, jitter, freezes, missing frames and a network-limited bitrate. Diagnostics names the largest contributor.

**Path.** The app reports what the selected candidate pair proves: relayed, across a NAT, or direct. For a direct link it classifies the addresses where the browser reveals them: private LAN, iPhone hotspot (172.20.10.0/28), or self-assigned link-local. It does not claim "Wi-Fi" or "Ethernet": browsers do not expose the interface type.

## Monitor tools

The picture is a native `<video>` element. Everything else is drawn on top of it and nothing alters the stream.

- **Focus peaking and zebras** are one WebGL fragment shader that reads the video as a texture and outputs a transparent overlay. Peaking is a Sobel edge detector on luma, sampled at the video's own pixel pitch.
- **Histogram** reads a 256-pixel-wide copy of the frame eight times a second.
- **Guides** are SVG in the picture's coordinate space, so they follow zoom, pan and rotation.
- **Zoom, pan, rotate, mirror, fill** are CSS transforms.
- **Recording** uses `MediaRecorder` on the received stream. It is a proxy recording, re-encoded by the browser.

The tools measure the picture after compression. They describe the stream, not the sensor.

## Installable app

`vite-plugin-pwa` generates the manifest and a service worker that precaches the app shell. Updates are never applied automatically, because reloading the page would cut a live stream; the home screen offers the update instead.

The build uses relative URLs and hash routing, so the same files work at `https://user.github.io/camlink/`, on a custom domain, or under any other path, with no server rewrites.
