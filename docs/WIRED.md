# Wi-Fi, wired Ethernet and USB

There are three ways people expect to link an iPhone and an iPad. They are not equally possible for a web app, and this page says which is which.

| Mode | Works? | What you need |
| --- | --- | --- |
| **Wi-Fi**, same network | Yes | Nothing extra |
| **Wired Ethernet** | Yes | A USB Ethernet adapter on each device, and a router or switch |
| **Direct USB cable**, iPhone to iPad | **No** | Not possible for a web app on iOS |
| **HDMI capture** (the cable-only alternative) | Yes, with limits | HDMI adapter, USB capture adapter, USB-C iPad |

In the first two the video is the same WebRTC stream; only the network underneath changes. The third cannot be done. The fourth is a different path that uses no network at all.

None of these were tested on physical devices. The first two rest on documented behaviour; the notes say where something is expected but unconfirmed.

## Wi-Fi

Join both devices to the same network and pair. The video goes directly between them over the local network.

For the best result:

- Use 5 GHz or 6 GHz, and stay near the access point. 4K at the default bitrate needs roughly 30 to 50 Mbit/s of clean air time.
- Avoid guest networks. "Client isolation" stops devices on the same Wi-Fi from talking to each other. CAMLINK then reports that it cannot connect directly.
- Both devices need internet access at the moment of pairing, to reach the signaling relays.

### Personal Hotspot

With no Wi-Fi around, turn on Personal Hotspot on the iPhone and join it from the iPad. The iPad reaches the internet through the phone, which covers signaling.

This is **expected to work but unconfirmed**. Safari only offers the address of the interface that leads to the internet, and on the hotspot host that is the cellular interface, not the hotspot one. The iPad can normally still reach the phone directly, and CAMLINK labels such a link `HOTSPOT`. If it reports that it cannot connect directly, use a shared Wi-Fi network or a travel router instead.

## Wired Ethernet

The steadiest option: no radio, no interference.

1. Plug a **USB Ethernet adapter** into each device.
   - iPhone 15 and later, and USB-C iPads: any USB-C Ethernet adapter.
   - Lightning iPhones: the Lightning to USB 3 Camera Adapter with a USB Ethernet adapter, usually with power connected.
2. Cable both adapters to the **same router or switch**. It must hand out addresses (DHCP) and have internet access for pairing.
3. Turn **Wi-Fi off on both devices**, so iOS sends traffic through the cable.
4. Pair as usual.

An **Ethernet** row appears in Settings, below Wi-Fi, while an adapter is attached.

### Confirming the cable is in use

A web page cannot see whether an address belongs to Wi-Fi or Ethernet; browsers do not expose that. CAMLINK therefore shows `LAN` for both and does not pretend otherwise. To check for yourself:

1. On the iPhone open Settings → Ethernet and note the IP address.
2. In CAMLINK on the iPhone open Info → Link → **This device**.

If the two match, the stream is leaving through the cable. With Wi-Fi switched off there is no other route.

### Not supported: two adapters and one cable, no router

iOS does bring up a link between two adapters cabled back to back, with self-assigned addresses. CAMLINK cannot use it, for two reasons:

- Safari's WebRTC only offers the interface that leads to the internet, and this link leads nowhere.
- Pairing needs the signaling relays, so both devices need internet access anyway.

If each device also has Wi-Fi or cellular, the stream runs over that and ignores the cable.

## Direct USB cable

**A web app cannot stream over a USB cable between an iPhone and an iPad.** Three separate things stand in the way:

1. **The cable carries no network.** Between an iPhone and an iPad, a USB-C cable charges and imports photos. Apple's developer support states it plainly: "USB-C doesn't support an Ethernet-like protocol directly; you need those two Ethernet dongles."
2. **Safari has no USB access.** WebUSB, Web Serial and WebHID do not exist in Safari on iOS or iPadOS, so a web page cannot talk to a USB device at all.
3. **An iPhone is not a USB camera.** iPadOS can use USB cameras, but an iPhone does not present itself as one.

### What about sharing the hotspot over the cable?

An iPhone can share its connection over USB to a *computer*. Doing the same to an iPad is not documented by Apple, and reports conflict: it works on some model and OS combinations, fails on others, and on recent iPadOS the iPad lists the phone under Ethernet without ever getting an address. CAMLINK does not rely on it. If it happens to work on your devices, CAMLINK will use the link like any other network and label it `HOTSPOT`.

## HDMI capture: a cable-only alternative

If the link must be a cable with no network involved, use video instead of data:

```
iPhone ── USB-C to HDMI adapter ── HDMI cable ── USB HDMI capture adapter ── iPad (USB-C)
```

- iPhone 15 and later (except iPhone 16e and 17e) output video over USB-C.
- iPadOS 17 and later on USB-C iPads accepts USB video devices, and Safari lists a capture adapter as a camera.

On the iPad open CAMLINK → Monitor → **Wired input** and pick the capture device. Every monitoring tool works on it: grid, guides, peaking, zebras, histogram, zoom, recording.

Limits worth knowing:

- **The iPhone sends its screen.** Unless an app has a dedicated clean video output, the HDMI signal is a mirror of the display. Use a camera app with clean HDMI output, or CAMLINK's Camera with **Clean** enabled, which hides every overlay.
- **It is the display's picture, not the sensor's.** A mirrored screen is typically a 1080p frame with the picture letterboxed inside it.
- **Capture adapters add delay**, commonly 50 to 120 ms, and the cheap ones compress.
- **No remote control.** There is no data path, so the monitor cannot change camera settings.
- This path is expected to work from Apple's documentation, but no specific capture adapter was tested.

## Summary

- At home or in a studio: **Wi-Fi** on 5 GHz.
- When Wi-Fi is crowded or you need it steady: **Ethernet adapters** into the same router, Wi-Fi off.
- No network at all, cable only: **HDMI capture**, accepting that it shows the phone's screen.
- A single USB cable between the two devices: not possible from a web app.
