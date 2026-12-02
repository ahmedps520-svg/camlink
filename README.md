# CAMLINK

Turn an iPhone into a live camera and an iPad into its wireless monitor.

The iPad shows a QR code, the iPhone scans it, and the live picture appears on the iPad. Video travels directly between the two devices over WebRTC. CAMLINK is an installable web app (PWA) served as static files from GitHub Pages; there is no account and no backend to run.

![The monitor showing a live picture with grid, safe areas, focus peaking and histogram](docs/images/monitor-live.png)

<sub>Screenshots show the browser test pattern used by the automated tests.</sub>

## Status: read this first

The whole flow is covered by automated tests that drive two real browsers over a real WebRTC connection: pairing by scanning the QR code, live video, the monitoring tools, remote control, recording, recovery from a network dropout, and the TURN relay. Those tests pass locally and on GitHub's runners.

**It has not been run on a physical iPhone or iPad.** The tests use Chromium. Everything specific to iOS and Safari was written from WebKit's source code and Apple's documentation, and the app checks at run time and reports what it actually gets. See [What has and has not been verified](#what-has-and-has-not-been-verified) before relying on it.

## Use it

1. On the **iPad**, open CAMLINK and choose **Monitor**. A QR code appears.
2. On the **iPhone**, open CAMLINK and choose **Camera**. Allow camera access.
3. Point the iPhone at the code.

The picture appears on the iPad. Both devices need internet access at that moment, to exchange the pairing handshake; after that the video is direct.

You can also scan the code with the iPhone's own Camera app. That opens CAMLINK in Safari and connects straight away.

| | |
| --- | --- |
| ![Pairing screen with QR code](docs/images/monitor-pairing.png) | ![Camera view on the phone](docs/images/camera-live.png) |
| The monitor waiting for a camera | The camera while streaming |

### On the monitor

- **Status bar**: resolution, frame rate, bitrate, latency, codec, link quality and path, camera battery where available, record timer. Every figure is measured, not nominal.
- **Tools**: thirds grid, centre crosshair, safe areas, frame guides (2.39:1, 1.85:1, 16:9, 4:3, 1:1, 4:5, 9:16), focus peaking, zebras, histogram.
- **View**: pinch to zoom, drag to pan, double-tap to punch in; fit or fill; rotate; mirror; full screen. These change only what the screen shows, never the stream.
- **Camera**: change the phone's lens, resolution, frame rate, zoom, torch, codec and bitrate from the iPad.
- **Rec**: record what the monitor receives (a proxy clip, re-encoded by the browser).
- Controls fade out after four seconds; tap the picture to bring them back.

### On the camera

- Front/rear and lens selection, resolution, frame rate, zoom and torch where the phone offers them.
- **Standby** blanks the screen to save power while the stream continues.
- **Clean** hides every overlay, for mirroring the phone's screen over HDMI.
- A red frame appears while the monitor is recording.

## What to expect on iPhone and iPad

Safari decides what a web app can do with the camera. These limits come from WebKit's source and bug tracker; details and sources are in [docs/RESEARCH.md](docs/RESEARCH.md).

| | |
| --- | --- |
| Highest resolution | **3840×2160 (4K)**. The 12 MP 4:3 format (4032×3024) is offered too |
| Frame rate at 4K, 1080p and 720p | **30 fps**. Safari does not offer 60 fps at these sizes |
| 60 fps | Available at **1440×1080** (4:3) and smaller |
| 4K at 60 fps, 120 fps, 240 fps | Not available in Safari |
| Codecs | H.264 and HEVC, hardware encoded and decoded |
| Compression | Always compressed. Uncompressed video is not possible over WebRTC |
| Manual focus, exposure, ISO, shutter | Not available to web apps on iOS |
| Zoom, torch, white-balance lock | Available |
| Lock rotation from the app | Not possible on iOS; use Control Centre's lock and Rotate on the monitor |
| Camera while the app is in the background | iOS stops it. The monitor shows "Camera paused" |
| Battery level | Not exposed by Safari |

**Default format.** The first time, the camera uses the largest 16:9 size it reports at 30 fps: 4K30 on current iPhones. It then checks that the phone's encoder really sustains it. If the encoder falls behind, the app shows the real frame rate and offers the next size down. If the encoder produces nothing at all, it falls back to 1080p and says why. To get 60 fps, pick 60 in the frame-rate list: the app steps the size down to 1440×1080 and tells you.

**Never silently lower.** The app shows the format requested, the format the camera delivers, and the format actually sent and received. Whenever they differ, a banner states the numbers and the cause.

**Latency.** Expect a few frames on a good local network. The monitor measures it per frame where the browser allows, and otherwise sums the measured stages, and labels which of the two it is showing.

## Wi-Fi, wired Ethernet and USB

| Mode | Works? | Needs |
| --- | --- | --- |
| **Wi-Fi**, same network | Yes | Nothing extra |
| **Wired Ethernet** | Yes | A USB Ethernet adapter on each device, both cabled to the same router; Wi-Fi off |
| **Direct USB cable**, iPhone to iPad | **No** | Not possible for a web app |
| **HDMI capture** | Yes, with limits | HDMI adapter, USB capture adapter, USB-C iPad |

A USB cable between an iPhone and an iPad carries no network, and Safari gives web apps no USB access, so there is nothing to stream through. The cable-only alternative is HDMI: the iPhone's video output into a USB capture adapter on the iPad, which the monitor shows under **Wired input**.

A web page cannot tell Wi-Fi from Ethernet, so the HUD shows `LAN` for both. The guide explains how to confirm which is in use. Full details: [docs/WIRED.md](docs/WIRED.md). The same guide is in the app under "Wi-Fi, wired and USB explained".

## Install on iPhone and iPad

1. Open the site in **Safari**.
2. Tap **Share**, then **Add to Home Screen**, then **Add**.

The app then opens full screen with no browser bars, and starts without a connection once it has been opened online.

Two things to know on iPhone:

- iOS asks for camera permission again each time a Home Screen app is opened.
- Home Screen apps on iOS have long-standing camera bugs: the camera occasionally fails to start. If that happens, close the app completely and reopen it, or use CAMLINK in Safari for the camera. The monitor is unaffected.

Requires iOS or iPadOS 16.4 or later; 18 or later is recommended (HEVC, and screen wake lock in installed apps from 18.4).

## Deploy your own copy to GitHub Pages

The repository includes a workflow, `.github/workflows/deploy.yml`, that lints, tests and builds every push, and publishes `main` to GitHub Pages.

1. **Enable Pages.** In the repository on GitHub: Settings → Pages → Build and deployment → Source: **GitHub Actions**.
2. **Get the code onto `main`.** Merge this branch into `main`.
3. **Wait for the workflow.** Under the Actions tab, "Test and deploy" runs. When "Publish to GitHub Pages" finishes, it shows the address.

For this repository that is `https://ahmedps520-svg.github.io/camlink/`.

If the workflow ran before Pages was enabled, the publish step fails. Enable Pages, then re-run the workflow from the Actions tab.

The build uses relative paths and hash routing, so it works under any repository name or custom domain with no configuration. GitHub Pages requires a public repository on a free account.

### Optional configuration

Set these as repository **variables** (Settings → Secrets and variables → Actions → Variables), then re-run the workflow.

| Variable | Purpose |
| --- | --- |
| `VITE_SIGNALING_RELAYS` | Relays to use for the pairing handshake, comma separated, for example `relay:wss://camlink-relay.you.workers.dev` |
| `VITE_TURN_CREDENTIALS_URL` | Address that returns short-lived TURN credentials |
| `VITE_ICE_SERVERS` | JSON array of ICE servers, replacing the built-in STUN list |

Everything in a static site is public. Do not put secrets in these variables.

### Signaling

GitHub Pages cannot run a server, so the pairing handshake goes through relays. Out of the box CAMLINK uses four free public MQTT brokers at once. Every message is end-to-end encrypted, so they see nothing useful, but they are test services with no availability promise.

For anything you depend on, deploy the included relay. On Cloudflare Workers it is free and takes about five minutes:

```bash
cd server/relay-cloudflare
npm install
npx wrangler login
npx wrangler deploy
```

Then set `VITE_SIGNALING_RELAYS`, or enter the relay in the app under Monitor → Settings. Full instructions, the Node.js and Docker versions, and TURN setup: [docs/SIGNALING.md](docs/SIGNALING.md).

## Develop

Requires Node.js 22.12 or later.

```bash
npm install
npm run dev          # http://localhost:5173
```

To try it on real devices before deploying, both need a secure page for camera access:

```bash
npm run dev:https    # self-signed certificate, reachable on your network
```

Open `https://<your computer's address>:5173` on both devices and accept the certificate warning. The service worker does not register under an untrusted certificate, so install-to-Home-Screen behaviour is only testable from the deployed site.

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm run dev:https` | Development server over HTTPS for phones and tablets |
| `npm run build` | Type-check and build to `dist/` |
| `npm run preview` | Serve the built site |
| `npm run lint` | Lint |
| `npm test` | Unit and integration tests |
| `npm run test:e2e` | End-to-end tests (run `npm run build` first) |
| `npm run test:public-relays` | Pair through the built-in public relays and report which are reachable |
| `npm run relay` | Run the signaling relay locally on port 8787 |
| `npm run relay:probe -- <address>` | Check that a relay speaks the protocol |
| `npm run icons` | Regenerate the app icons |

### Tests

- **Unit and integration** (`npm test`): pairing tickets, the key schedule, the MQTT codec, codec selection, SDP handling, bitrate targets, quality scoring, path classification, alerts; the camera controller against a model of an iPhone camera in Safari (which sizes offer which frame rates); and the signaling stack against a real MQTT broker and the real relay.
- **End to end** (`npm run test:e2e`): two separate Chromium processes, the production build served from a sub-path like GitHub Pages, the real relay, real WebRTC. First run `npx playwright install chromium`.

The end-to-end tests include one where the camera's fake webcam plays a photo of the monitor's QR code and has to decode it, one that cuts the network between the peers with firewall rules and checks that the link heals, and one that relays the video through a real TURN server.

## How it works

```
iPad (monitor)                                    iPhone (camera)
  shows QR code   <──────── scan ────────────────   scans QR code
  encrypted handshake ─── signaling relays ───────  encrypted handshake
  <video> + tools <══ WebRTC video, peer to peer ══ camera track
```

- **Pairing.** The QR code carries a one-time secret and the fingerprint of the monitor's key. The devices run an authenticated key exchange and move to keys derived from it. A used code is dead, and a session accepts one camera.
- **Signaling.** A few kilobytes of AES-GCM-sealed messages through redundant relays. Relays cannot read, forge or get into the video path.
- **Video.** A direct WebRTC connection. The camera raises WebRTC's default 2.5 Mbit/s ceiling to a budget sized for the format, starts near that rate, and is told to drop frames before detail.
- **Recovery.** Brief interruptions heal by themselves; longer ones trigger an ICE restart, then a rebuilt connection, for as long as the session lasts. A page reload resumes the session without re-pairing.

Full description: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## What has and has not been verified

**Verified by automated tests** (Chromium, locally and on GitHub Actions):

- Pairing by scanning the QR code from live video, and by opening the pairing link
- Peer-to-peer video with the measured resolution, frame rate, bitrate, latency and path in the HUD
- Grid, crosshair, guides, focus peaking, zebras, histogram, zoom by mouse wheel and by touch, rotate
- Remote control of the camera's format from the monitor
- Recording to a file, and the tally on the camera
- A used code refused to a second device; malformed and unknown codes explained
- Pairing codes rotating out
- Recovery after a full network cut between the peers, after either page reloads, and through a signaling outage
- A TURN relay in relay-only mode
- Pairing through a built-in public broker with no configuration (shiftr.io, the one on port 443), run by hand from the build environment
- The wired capture-input view
- The app shell under a sub-path, the manifest and icons, and loading offline
- Both relay servers against the same protocol checks, the Cloudflare one in Cloudflare's local runtime

**Not verified:**

- **Anything on a physical iPhone or iPad.** No device was available. This is the main caveat.
- Three of the four built-in public MQTT brokers (EMQX, HiveMQ, Mosquitto). They use ports the build environment blocks. The fourth was tested; see above. Run `npm run test:public-relays` to see which ones work from your network.
- 4K from an iPhone end to end. WebKit exposes 4K capture and permits encoding it; no measurement was found.
- The iPhone's Personal Hotspot as the link. Expected to work; see [docs/WIRED.md](docs/WIRED.md).
- A specific HDMI capture adapter on an iPad.
- The Cloudflare relay deployed to Cloudflare, and Cloudflare's TURN service.

**Check these first on your devices:**

1. Pair on the same Wi-Fi. Does the picture appear, and what do Res and Fps read on the monitor?
2. Open Info on both devices. Is the path `LAN` or `DIRECT`, and is "Limited by" none?
3. Leave it running for ten minutes at the default format. Does the frame rate hold, and does the phone stay cool enough?
4. Background the app on the phone and return. Does the monitor say "Camera paused" and then recover?
5. Rotate the phone. Does the picture follow?

If something misbehaves, **Info → Copy log** on both devices captures what happened. See [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

## Documentation

| | |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Pairing, encryption, signaling, the video connection, recovery |
| [docs/RESEARCH.md](docs/RESEARCH.md) | What iOS and Safari allow, with sources |
| [docs/WIRED.md](docs/WIRED.md) | Wi-Fi, Ethernet, USB and HDMI capture |
| [docs/SIGNALING.md](docs/SIGNALING.md) | Relays, deploying your own, TURN |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Problems and what to do about them |

## Built with

React, TypeScript, Vite, Tailwind CSS, WebRTC, `qrcode` and `qr-scanner`, with `vite-plugin-pwa` for the service worker and manifest.
