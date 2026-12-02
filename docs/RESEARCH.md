# Platform research

What iOS, iPadOS and Safari actually allow, researched before the app was written (December 2026). It covers Safari 17 to 27; Apple moved to year-based version numbers, so Safari 26 shipped in September 2025 and Safari 27 in September 2026.

Each finding is marked:

- **Source**: read from WebKit source code, Apple release notes, or Apple documentation.
- **Report**: from a bug report or third-party measurement. Plausible, not confirmed by Apple.
- **Unverified**: no evidence found either way.

Nothing in this document was measured on a physical iPhone or iPad. Where the app's behaviour depends on a finding, the app checks at run time and reports what it gets, so a wrong finding shows up as a visible read-out, not as a silent failure.

## Summary: what to expect

| Question | Answer |
| --- | --- |
| Highest resolution Safari exposes | 3840×2160 video, and the 12 MP photo format 4032×3024 |
| Frame rate at 4K, 1080p, 720p | 30 fps. Safari does not offer 60 fps at these sizes |
| Where 60 fps is available | 1440×1080 (4:3) and smaller |
| 4K at 60 fps, 120 fps, 240 fps | Not available |
| Hardware codecs in Safari WebRTC | H.264 and HEVC, encode and decode |
| Default WebRTC bitrate ceiling | About 2.5 Mbit/s at any resolution, unless raised |
| Manual focus, exposure, ISO, shutter | Not available to web apps on iOS |
| Zoom, torch, white-balance lock | Available |
| Lock screen rotation from a web app | Not possible on iOS or iPadOS |
| Camera while the app is in the background | Stopped by iOS |
| Direct USB cable between iPhone and iPad | No network link is created |

## 1. Camera capture

### Resolution and frame rate

- **Source.** WebKit builds one capture preset per distinct sensor-format size and keeps only the first format of each size, with that format's frame-rate range. There is no cap from a session preset. The code is unchanged from Safari 17.0 to 27.2.[^W1]
- **Report.** On an iPad Pro (M5, iPadOS 26.3) the first format for 1280×720, 1920×1080, 1920×1440, 3840×2160 and 4032×3024 is 1 to 30 fps. 60 fps exists only at 1024×768 and below, and at 1440×1080. The reported capability maximum is still 60 fps, and asking for exactly 120 fps fails.[^K1] This is an open WebKit bug.
- **Report.** `getCapabilities()` on iPhone 13 and 13 Pro (iOS 17) reports width 1 to 4032, height 1 to 3024, frame rate 1 to 60 for every camera.[^K2]
- **Unverified.** That iPhones use the same 30-fps-first format order as the iPad in the report. No `getSettings()` read-out of 3840×2160 from an iPhone was found; WebKit exposes that size whenever the camera has the format.
- **Report.** An older measurement (iPhone 12 and later, iOS 16, last tested May 2023) saw 1080p60 negotiated with 20 to 45 fps actually delivered.[^V1] It predates the format behaviour above.

**What the app does about it.** It lists 1440×1080 as a format, because that is the route to 60 fps. When a frame rate is picked that the chosen size cannot do, it steps the size down until the rate is reached, and says so. When a size is picked that cannot do the current rate, it keeps the size and reports the rate it got.

### How constraints behave

- **Source.** Any size up to the maximum is accepted: an exact native size if there is one, otherwise a larger format of the same aspect ratio scaled down, otherwise a larger format cropped. Nothing is upscaled.[^W2]
- **Source.** An `ideal` value is clamped to the capabilities, and an `ideal` frame rate is dropped when the chosen size cannot deliver it: 1080p with ideal 60 gives 1080p30. `exact`, `min` and `max` outside the capabilities, or an impossible combination, reject with `OverconstrainedError`.[^W4]
- **Source.** With no constraints the default is 640×480 at 30 fps.[^W3]
- **Source.** `applyConstraints()` on a live track reconfigures the running capture session.[^W1]
- **Report.** Asking for 1920×1080 with the phone upright gives a 1080×1920 track about 0.4 s after start. Asking for 1080×1920 gives a cropped landscape image.[^K3]

**What the app does about it.** It only uses `ideal` constraints, always in landscape terms, and reads the result back from the track.

### Camera controls

- **Source.** Supported: `zoom` since Safari 17.0 (maximum 4× on iOS 17, 10× on iOS 18 and later; minimum 0.5× on the virtual multi-lens cameras), `torch` and `whiteBalanceMode` since 17.4.[^W5]
- **Source.** Not implemented through Safari 27.2: `focusMode`, `exposureMode`, `exposureCompensation`, `exposureTime`, `iso`, `colorTemperature`, `pointsOfInterest`. `focusDistance` is reported as a capability (the lens's minimum focus distance) but cannot be set.[^W5]
- **Source.** `ImageCapture.takePhoto()` shipped in Safari 18.4, `grabFrame()` in 26.0.

**What the app does about it.** The controls panel is built from what the camera reports. On an iPhone that is zoom, torch and white-balance lock, and the panel names what is missing.

### Lenses

- **Source.** Separate lenses are listed since iOS 16.4. An iPhone 13 Pro lists Front Camera, Back Triple Camera, Back Dual Wide Camera, Back Ultra Wide Camera, Back Dual Camera, Back Camera and Back Telephoto Camera.[^K2]
- **Source.** Labels are the system's localised names, so they change with the phone's language.[^W6]
- **Source.** `facingMode: environment` prefers the virtual Triple or Dual Wide camera, which switches lenses automatically.[^W1]

**What the app does about it.** Front/rear switching uses `facingMode`, never label matching.

### Behaviour

- **Source.** One camera at a time: capturing from a different camera ends the page's existing track.[^W7]
- **Source.** When the page is hidden (tab switch, app in the background, screen locked) the camera track is muted, stays live, and unmutes on return. Interruptions behave the same way. The track ends only when capture fails.[^W8]
- **Source.** The display stays awake while the camera is active (Safari 17 and later).
- **Source.** Frames follow the interface orientation, not the accelerometer, and `getSettings()` swaps width and height.[^W10] With Portrait Orientation Lock on, frames therefore should not rotate (inferred from the code).

### Home Screen web apps

- **Source.** `getUserMedia` works in Home Screen web apps since iOS 13.4.[^K7]
- **Report.** The permission grant is not kept across launches.[^K8][^K9]
- **Report.** Open bugs: the camera failing or showing black only in Home Screen apps (reported through iOS 18.5),[^K13] and `getUserMedia` rejecting instantly until the app is force-quit on iOS 27.2.1 (filed November 2026).[^K10]

## 2. WebRTC in Safari

### Codecs

- **Source.** Send and receive lists are identical, in this order: H.264 Constrained High (`640c1f`) and Constrained Baseline (`42e01f`), each with packetization mode 1 then 0; H.265; VP8; VP9 profile 0; VP9 profile 2; AV1.[^R1]
- **Source.** H.265 is on by default since Safari 18.0. In 17.x it was behind a feature flag.[^R3]
- **Source.** AV1 is offered only on devices with a hardware AV1 decoder (through 27.2). AV1 encoding is always software.[^R7]
- **Source.** Hardware (VideoToolbox): H.264 and HEVC, encode and decode. Software: VP8 both ways, VP9 and AV1 encode.[^R1]

**What the app does about it.** "Auto" picks H.264 up to 1080p and HEVC above it, and offers only codecs both devices report.

### Resolution limits when sending

- **Source.** The level 3.1 in Safari's H.264 SDP does not cap the encoder: on devices WebKit asks VideoToolbox for an automatic level. It only clamps the encoder's expected-frame-rate hint; the effect is unmeasured.[^R10]
- **Source.** WebKit's size validation allows H.264 up to 7680×4320 and any HEVC size.[^R12]
- **Unverified.** 2160p30 sent end to end from an iPhone with either codec. No report or measurement was found.

**What the app does about it.** It watches the encoder. If a format produces no frames at all, it falls back to 1080p and says why. If a format runs slowly, it reports the real frame rate and offers the next size down; the choice stays with the user.

### Sender controls

- **Source.** With no setting, libwebrtc caps a video stream at 600 kbit/s up to 320×240, 1700 up to 640×480, 2000 up to 960×540 and **2500 kbit/s above that**. 720p, 1080p and 2160p all share the 2.5 Mbit/s cap. The start bitrate is 300 kbit/s.[^R14]
- **Source.** `maxBitrate`, `scaleResolutionDownBy`, `priority` and `networkPriority` are supported from 17.0. `degradationPreference` is accepted from 17.0; unset, it means "keep the frame rate and reduce resolution".[^R20]
- **Source.** `contentHint` "detail" selects "keep resolution", "motion" selects "keep frame rate".[^R23]
- **Source.** `x-google-start-bitrate` and `x-google-max-bitrate` are read from the remote description.[^R27]
- **Source.** `setCodecPreferences` does not depend on direction, so it works on a receive-only transceiver.[^R26]

**What the app does about it.** It sets a bitrate ceiling sized to the format, a high start bitrate, and "keep resolution" by default.

### Receiver latency

- **Source.** `jitterBufferTarget` exists only in Safari 27.0 and later, and sets a minimum delay, so it cannot push below the adaptive buffer. `playoutDelayHint` does not exist in WebKit.[^R30]
- **Source.** `requestVideoFrameCallback` (Safari 15.4) carries `captureTime` for WebRTC frames once the frame has an NTP time.[^W11]

**What the app does about it.** The stream is video only, which avoids audio/video sync buffering. Latency is read from per-frame capture timestamps where the browser provides them and checked against the sum of the individually measured stages.

### Statistics

- **Source.** Safari reports frame size, frame rate, bitrate counters, encode and decode time, jitter-buffer delay, freezes (17.4 and later) and `qualityLimitationReason` (17.4 and later).[^R33]
- **Source.** Safari never reports `encoderImplementation`, `decoderImplementation` or the power-efficient flags. It blanks the address of host and peer-reflexive candidates and never fills `relayProtocol`.[^R34]

**What the app does about it.** Fields Safari omits are shown as "not reported by this browser". The link's addresses are recovered from the candidates the devices exchanged.

### Network

- **Source.** Host candidates are `.local` mDNS names until `getUserMedia` is granted in that page, then real addresses.[^R35]
- **Source.** Only the default-route interface is gathered: one IPv4 and one IPv6 address (Safari 18.0 and later).[^R38]
- **Source.** Apple states that traffic from Safari "doesn't require local network access" permission.[^R40]
- **Unverified.** A receive-only page connecting on a LAN, which is the monitor's situation. The code path says it should work: the monitor offers an mDNS name, the camera a real address.
- **Unverified.** The iPhone's Personal Hotspot. The risk is that the hotspot host's default route is cellular, so its hotspot address is not offered.

## 3. Other web APIs

| API | Status on iOS and iPadOS |
| --- | --- |
| `screen.orientation.lock()` | Not shipped on iPhone or iPad, in Safari or in web apps[^M1] |
| Manifest `orientation` | Parsed, not honoured |
| Screen Wake Lock | Safari 16.4. Did not work in Home Screen web apps until iOS 18.4[^K12] |
| Fullscreen API | iPad since 16.4. iPhone has no element fullscreen |
| Battery Status | Not supported |
| BarcodeDetector | Not shipped (behind a flag) |
| MediaRecorder | MP4 (H.264) since 14.3; WebM and HEVC since 18.4 |
| Network Information | Not supported |
| WebUSB, Web Serial, Web Bluetooth, WebHID | Not supported |
| WebTransport | Safari 26.4. Client to server only, so of no use between two devices |

## 4. Wired connections

- **Source.** Apple documents only charging and photo import between an iPhone and an iPad over a cable.[^A1]
- **Source.** A plain cable gives no IP link. Apple developer support, July 2025: "USB-C doesn't support an Ethernet-like protocol directly; you need those two Ethernet dongles".[^A4]
- **Report.** Personal Hotspot over USB to an iPad is undocumented, with conflicting reports: it works for some users, fails for others, and on iPadOS 26 the iPad lists the iPhone under Ethernet but gets no address.[^A6]
- **Source.** USB Ethernet adapters are supported on iPhone 15 and later and on USB-C iPads; Lightning iPhones through the Lightning to USB 3 Camera Adapter.[^A1] An "Ethernet" row appears in Settings while one is attached.
- **Source.** Two adapters cabled back to back with no router do come up with link-local addresses.[^A4] **Unverified:** whether Safari's WebRTC uses such an interface. It gathers only the default-route interface, and a link-local-only link has no default route.
- **Source.** iPadOS 17 and later on USB-C iPads accepts USB video devices, including HDMI capture adapters, and WebKit uses them.[^A17]
- **Source.** An iPhone cannot host a USB camera and does not present itself as one.[^A19]
- **Source.** iPhone 15 and later (except 16e and 17e) output video over USB-C, mirroring the screen unless the app has a second-screen mode.[^A1]

See [WIRED.md](WIRED.md) for what this means in practice.

## 5. Signaling and relay infrastructure

- **Source.** Public MQTT brokers that accept anonymous secure-WebSocket connections: `wss://broker.emqx.io:8084/mqtt`, `wss://broker.hivemq.com:8884/mqtt`, `wss://test.mosquitto.org:8081`, and `wss://public.cloud.shiftr.io` on port 443 with the fixed login `public` / `public`. Their operators publish them for testing only.[^B1]
- **Report.** `mqtt.eclipseprojects.io` was not answering in November 2026, so it is not used.
- **Tested.** Pairing through `public.cloud.shiftr.io` worked from the build environment. The other three use ports that environment blocks and were not tested.
- **Source.** Cloudflare Durable Objects are available on the Workers Free plan (SQLite-backed), including WebSocket hibernation.[^B2]
- **Source.** Cloudflare's TURN service has a 1,000 GB free tier. Credentials are minted by `POST https://rtc.live.cloudflare.com/v1/turn/keys/{key id}/credentials/generate-ice-servers` with a bearer token.[^B3]
- **Report.** Metered's Open Relay TURN now needs an account and API key; the old shared login is rejected.

See [SIGNALING.md](SIGNALING.md).

## Sources

[^W1]: WebKit, `Source/WebCore/platform/mediastream/cocoa/AVVideoCaptureSource.mm`, https://github.com/WebKit/WebKit
[^W2]: WebKit, `Source/WebCore/platform/mediastream/RealtimeVideoCaptureSource.cpp`
[^W3]: WebKit, `Source/WebCore/platform/mediastream/MediaConstraints.cpp`
[^W4]: WebKit, `Source/WebCore/platform/mediastream/RealtimeMediaSource.cpp`
[^W5]: WebKit, `Source/WebCore/Modules/mediastream/MediaTrackCapabilities.idl` and `MediaTrackConstraints.idl`, compared across release branches; https://webkit.org/blog/15063/webkit-features-in-safari-17-4/
[^W6]: WebKit, `Source/WebCore/platform/mediastream/cocoa/AVCaptureDeviceManager.mm`
[^W7]: WebKit, `Source/WebKit/GPUProcess/webrtc/UserMediaCaptureManagerProxy.cpp`
[^W8]: WebKit, `Source/WebCore/dom/Document.cpp`
[^W10]: WebKit, `Source/WebKit/UIProcess/API/ios/WKWebViewIOS.mm`
[^W11]: WebKit, `Source/WebCore/platform/mediastream/RealtimeIncomingVideoSource.cpp`
[^K1]: https://bugs.webkit.org/show_bug.cgi?id=320399
[^K2]: https://bugs.webkit.org/show_bug.cgi?id=260327
[^K3]: https://bugs.webkit.org/show_bug.cgi?id=323550
[^K7]: https://bugs.webkit.org/show_bug.cgi?id=185448
[^K8]: https://bugs.webkit.org/show_bug.cgi?id=215884
[^K9]: https://bugs.webkit.org/show_bug.cgi?id=327237
[^K10]: https://bugs.webkit.org/show_bug.cgi?id=332895
[^K12]: https://bugs.webkit.org/show_bug.cgi?id=254545
[^K13]: https://bugs.webkit.org/show_bug.cgi?id=252465
[^V1]: https://docs.vdo.ninja/guides/how-to-get-iphones-to-output-1080p-videos
[^R1]: WebKit, `Source/ThirdParty/libwebrtc/Source/webrtc/webkit_sdk/objc/components/video_codec/RTCDefaultVideoEncoderFactory.m`
[^R3]: WebKit, `Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml`; https://developer.apple.com/documentation/safari-release-notes/safari-18-release-notes
[^R7]: WebKit, `Source/WebKit/WebProcess/GPU/webrtc/LibWebRTCCodecs.cpp`
[^R10]: WebKit, `.../webkit_sdk/objc/components/video_codec/RTCVideoEncoderH264.mm`
[^R12]: WebKit, `Source/WebKit/GPUProcess/webrtc/LibWebRTCCodecsProxy.mm`
[^R14]: WebKit, `Source/ThirdParty/libwebrtc/Source/webrtc/video/config/encoder_stream_factory.cc` and `api/transport/bitrate_settings.h`
[^R20]: WebKit, `Source/WebCore/Modules/mediastream/RTCRtpSendParameters.idl`
[^R23]: WebKit, `Source/ThirdParty/libwebrtc/Source/webrtc/media/engine/webrtc_video_engine.cc`
[^R26]: WebKit, `Source/ThirdParty/libwebrtc/Source/webrtc/pc/rtp_transceiver.cc`
[^R27]: WebKit, `Source/ThirdParty/libwebrtc/Source/webrtc/media/engine/webrtc_media_engine.cc`
[^R30]: WebKit, `Source/WebCore/Modules/mediastream/RTCRtpReceiver.idl`; https://developer.apple.com/documentation/safari-release-notes/safari-27-release-notes
[^R33]: WebKit, `Source/WebCore/Modules/mediastream/RTCStatsReport.idl`
[^R34]: WebKit, `Source/WebCore/Modules/mediastream/libwebrtc/LibWebRTCStatsCollector.cpp`
[^R35]: WebKit, `Source/WebCore/Modules/mediastream/RTCController.cpp`
[^R38]: WebKit, `Source/WebKit/WebProcess/Network/webrtc/LibWebRTCNetworkManager.cpp`
[^R40]: https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy
[^M1]: https://github.com/mdn/browser-compat-data (`api/ScreenOrientation.json`)
[^A1]: https://support.apple.com/en-us/105099
[^A4]: https://developer.apple.com/forums/thread/790725
[^A6]: https://discussions.apple.com/thread/253356941, https://discussions.apple.com/thread/256165825
[^A17]: https://developer.apple.com/videos/play/wwdc2023/10106/
[^A19]: https://developer.apple.com/forums/thread/816019
[^B1]: https://www.emqx.com/en/mqtt/public-mqtt5-broker, https://www.mqtt-dashboard.com/, https://test.mosquitto.org/, https://www.shiftr.io/docs/manuals/javascript
[^B2]: https://developers.cloudflare.com/durable-objects/platform/pricing/
[^B3]: https://developers.cloudflare.com/realtime/turn/generate-credentials/
