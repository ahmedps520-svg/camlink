# Troubleshooting

Start with **Info** (the ⓘ button on either device). It shows the link state, what is being captured, sent and received, the signaling relays, and an event log with a **Copy log** button. iOS has no developer console without a Mac, so that log is the first thing to look at.

## Pairing

### The monitor shows "0/4 relays online"

The monitor cannot reach any signaling relay.

- Check that the iPad has internet access. Pairing needs it on both devices.
- Some networks block the ports the public brokers use. One of the built-in relays is on port 443 and usually gets through; if none does, the network is filtering WebSocket traffic.
- The public brokers are free test services and can be down. Open Info → Signaling relays to see each one's error.
- For a dependable setup, run your own relay. See [SIGNALING.md](SIGNALING.md).

### The phone says "The monitor did not answer"

The phone reached a relay but got no reply.

- The code may no longer be on the monitor's screen. Codes are replaced every three minutes; scan the one showing now.
- The two devices may have no relay in common, for example when one is on a network that blocks most of them. Compare Info → Signaling relays on both.
- The monitor page may have been reloaded or put to sleep. Wake it and scan again.

### "That monitor already has a camera"

A code works once. Tap **New code** on the monitor and scan the new one.

### "This code has expired"

Scan the code currently on screen. If this happens with a fresh code, check that both devices have the right date and time: a clock that is minutes off makes fresh codes look expired.

### "Security check failed"

The device that answered is not the monitor that displayed the code. Scan again. If it repeats, tap **New code** first.

### The phone's Camera app opens Safari instead of the installed app

That is how iOS handles links: it opens them in Safari, not in a Home Screen app. Pairing works the same from Safari. To pair inside the installed app, open CAMLINK → Camera and scan from there.

## Connecting

### "The devices cannot reach each other directly"

Pairing worked but no direct network path was found.

- Put both devices on the **same Wi-Fi network**.
- Avoid guest networks and networks with client isolation.
- On the iPhone's Personal Hotspot, see the note in [WIRED.md](WIRED.md#personal-hotspot).
- If the devices must be on different networks, configure a TURN relay. See [SIGNALING.md](SIGNALING.md#turn-when-a-direct-connection-is-impossible).

### Connected, but the HUD shows RELAY or WAN

- `RELAY`: the video is going through your TURN server. It works, with more delay. Put both devices on one network for a direct link.
- `WAN`: the devices are connected across the internet, not a shared local network. Check that both are on the same Wi-Fi.
- `DIRECT`: a direct link whose addresses the browser hides. Safari does this for the monitor. It is not a problem.

### The picture never starts on the monitor

- If a **Tap to start the picture** button appears, tap it. iOS can block video from starting by itself, notably in Low Power Mode.
- If the monitor shows "Waiting for the first frame", look at the phone: the camera may be interrupted.

## Picture quality

### The resolution or frame rate is not what I chose

The banner says what was delivered and why. The common cases on iPhone:

- **"60 fps is not available at 1920×1080 on this camera."** Safari offers 30 fps at 720p, 1080p and 4K. 60 fps is available at 1440×1080 (listed as "1080p 4:3") and below. Picking 60 fps steps the size down to one that can do it.
- **"Sending … instead of the captured …"** The encoder scaled the picture down. The reason follows: the network, or the phone's encoder.
- **"Sending 14 fps of the 30 fps captured"** The encoder cannot keep up, usually at 4K on an older or hot phone. Use the size the app offers, or pick 1080p.

See [RESEARCH.md](RESEARCH.md#1-camera-capture) for the details.

### The picture is soft or blocky

- Check **Rate** in the HUD against the ceiling in Info. If the rate is far below the ceiling and the banner mentions the network, the link cannot carry more: move closer to the access point, use 5 GHz, or use Ethernet.
- The first second or two after connecting can be softer while the bitrate ramps up.
- In the camera panel (**Format** on the phone, **Camera** on the monitor), under Stream, make sure the bitrate ceiling is **Maximum** and the priority is **Protect detail**.

### Stutter or freezes

- Look at **Link** in the HUD and at loss and jitter in Info. Loss above 1 to 2 percent causes visible trouble.
- Wi-Fi is the usual cause: distance, walls, a crowded 2.4 GHz band, or other devices streaming.
- A hot phone throttles its encoder. 4K for long periods heats an iPhone quickly; 1080p runs cooler.
- Try **Protect motion** in the camera panel, under Stream, if smooth movement matters more than detail.

### Latency is higher than expected

Open Info → Latency for the breakdown.

- **Jitter buffer** large: the network is uneven, and the receiver buffers to cope. Improve the link.
- **Network** large: the path is not local (`WAN` or `RELAY`).
- **Encode** large: the format is too heavy for the phone. Lower the resolution.
- The figure excludes the sensor's readout and the display's refresh, roughly one frame each.

## Camera (iPhone)

### "Camera access is blocked"

Camera permission was refused.

- In Safari: tap the page menu in the address bar → Website Settings → Camera → Allow. Or Settings → Apps → Safari → Camera.
- Then tap **Try again**.

### The camera stops when I leave the app

That is iOS: it stops the camera whenever the app is not in front or the phone is locked. The monitor shows "Camera paused". Return to CAMLINK and the stream resumes. Keep the app open while shooting; use **Standby** to blank the screen without stopping the stream.

### The camera fails or shows black in the installed app

Home Screen apps on iOS have long-standing camera bugs: the camera occasionally fails to start, and iOS asks for permission again on every launch.

- Close CAMLINK completely (swipe it away in the app switcher) and open it again.
- If it keeps happening, use CAMLINK in Safari for the camera. The monitor is not affected and is fine as an installed app.

### The picture rotates when the phone tilts

iOS rotates the camera frames with the screen, and does not let web apps lock rotation.

- Turn on **Portrait Orientation Lock** in Control Centre. The frames then stay as they are when the phone tilts, including when it points straight down.
- If the phone is mounted sideways, use **Rotate** on the monitor to turn the picture upright. No resolution is lost.

### There are no focus, exposure or ISO controls

Safari on iPhone does not expose them to web apps. Zoom, torch and white-balance lock are available. The Camera panel lists what is missing.

### The phone gets hot or the battery drains

Capturing and encoding 4K is heavy.

- Use **Standby**: the screen goes black while the stream continues.
- Use 1080p.
- Keep the phone on power and out of direct sun.

## Monitor (iPad)

### The screen dims or locks

The app holds a screen wake lock while monitoring. Where the browser does not grant one, the pairing screen says "May auto-lock" and a banner appears.

- Set Settings → Display & Brightness → Auto-Lock to **Never** while monitoring.
- Wake lock did not work in Home Screen apps before iPadOS 18.4. Update, or use Safari.

### Full screen is missing

On iPad, use the **Full** button, or install the app to the Home Screen, where it always runs without browser bars. iPhone has no full screen mode for web pages; install the app instead.

### Focus peaking or zebras show nothing

- Peaking needs sharp edges. Raise **Sensitivity** in Options.
- Zebras mark areas at or above the threshold. Lower the threshold in Options.
- Both run on the GPU. If Options says WebGL is unavailable, they cannot run in this browser.
- These tools read the compressed stream, which softens fine detail. They are a guide.

### Recording

- Recording saves what the monitor received, re-encoded by the browser. It is a reference clip.
- The clip is held in memory until saved, and recording stops by itself at 1.5 GB.
- If the link is rebuilt during a recording, the clip ends there and is offered for saving.
- On iPad, **Save** opens the share sheet: choose Save Video or Save to Files.

## The app

### An update does not appear

The installed app keeps its cached version until you apply the update. Open the home screen of CAMLINK: when a newer version has been downloaded it shows **Update now**. Both devices should run the same version.

### The app will not open offline

It opens offline once it has been loaded online at least once. Pairing still needs internet access for signaling.

### After deploying, the page is blank or assets are missing

- In GitHub, check Settings → Pages → Source is **GitHub Actions**.
- Check the Actions tab for a failed run.
- The build uses relative paths, so it works under any repository name with no configuration.

## Reporting a problem

Include:

1. The copied event log from **Info** on both devices.
2. iPhone and iPad models and iOS versions.
3. What the HUD showed: resolution, frame rate, rate, link.
