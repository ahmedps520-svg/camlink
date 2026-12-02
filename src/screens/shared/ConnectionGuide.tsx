import type { ReactNode } from 'react';
import { Icon } from '../../ui/icons';
import { Sheet, cx } from '../../ui/primitives';

function Mode({
  icon,
  title,
  tag,
  tone,
  children,
}: {
  icon: ReactNode;
  title: string;
  tag: string;
  tone: 'ok' | 'warn' | 'bad';
  children: ReactNode;
}) {
  return (
    <section className="border-b border-line py-4 first:pt-1 last:border-b-0">
      <div className="flex items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-line-2 text-fg-2">{icon}</span>
        <div className="min-w-0">
          <h3 className="text-[14px] font-medium leading-tight text-fg">{title}</h3>
          <span
            className={cx(
              'label mt-1 inline-block',
              tone === 'ok' && '!text-ok',
              tone === 'warn' && '!text-warn',
              tone === 'bad' && '!text-bad',
            )}
          >
            {tag}
          </span>
        </div>
      </div>
      <div className="mt-2.5 space-y-2 text-[12.5px] leading-relaxed text-fg-2 [&_b]:font-medium [&_b]:text-fg">{children}</div>
    </section>
  );
}

/**
 * The three ways to link the devices, stated plainly: what works, what needs
 * hardware, and what a web app on iOS cannot do at all.
 */
export function ConnectionGuide({ onClose }: { onClose: () => void }) {
  return (
    <Sheet title="Connection guide" onClose={onClose} wide testId="guide-sheet">
      <p className="mb-2 text-[12.5px] leading-relaxed text-fg-3">
        Video always travels directly between the two devices (WebRTC, peer to peer). The internet is only used for
        the short encrypted handshake at pairing and when a dropped link is re-established.
      </p>

      <Mode icon={<Icon.Wifi />} title="Wi-Fi, same network" tag="Works · start here" tone="ok">
        <p>
          Join both devices to the <b>same Wi-Fi network</b>, ideally 5 GHz or 6 GHz and near the access point. Open
          Monitor on the iPad, Camera on the iPhone, scan the code.
        </p>
        <p>
          Guest networks and “client isolation” stop devices from talking to each other; use the main network. With no
          Wi-Fi around, turn on <b>Personal Hotspot</b> on the iPhone and join it from the iPad. If CAMLINK then
          reports that it cannot connect directly, use a shared Wi-Fi network instead.
        </p>
      </Mode>

      <Mode icon={<Icon.Cable />} title="Wired Ethernet" tag="Works · needs two adapters" tone="ok">
        <p>
          The steadiest link. Plug a <b>USB-C Ethernet adapter</b> into each device (iPhone 15 or later and USB-C
          iPads; Lightning iPhones through the Lightning to USB 3 Camera Adapter) and cable both to the{' '}
          <b>same router or switch</b>.
        </p>
        <p>
          Turn <b>Wi-Fi off on both devices</b> so iOS sends traffic through the cable, then pair as usual. An
          “Ethernet” row appears in Settings while the adapter is attached.
        </p>
        <p>
          Browsers do not tell web apps whether a link is Wi-Fi or cable, so CAMLINK cannot label it for you. To
          confirm, compare the address under Settings → Ethernet with “This device” in CAMLINK’s Diagnostics.
        </p>
        <p className="text-fg-3">
          Not supported: two adapters joined by a single cable with no router. iOS brings such a link up, but Safari
          only uses the interface that leads to the internet, and pairing needs internet access.
        </p>
      </Mode>

      <Mode icon={<Icon.Screen />} title="Direct USB cable, iPhone to iPad" tag="Not possible for a web app" tone="bad">
        <p>
          A USB-C cable between an iPhone and an iPad only charges and imports photos. iOS creates <b>no network
          link</b> over it, and Safari gives web apps no access to USB devices, so there is nothing for CAMLINK to
          stream through.
        </p>
        <p className="text-fg-3">
          Sharing the iPhone’s hotspot to an iPad over the cable is not documented by Apple and fails on many
          model and OS combinations, so CAMLINK does not rely on it. An iPhone also cannot present itself to an iPad as
          a USB camera.
        </p>
      </Mode>

      <Mode icon={<Icon.Monitor />} title="HDMI capture input" tag="Fully wired alternative · needs a capture adapter" tone="warn">
        <p>
          For a cable-only setup with no network at all: connect the iPhone’s USB-C port to an <b>HDMI adapter</b>,
          feed that into a <b>USB HDMI capture adapter</b>, and plug the capture adapter into a USB-C iPad (iPadOS 17
          or later). Safari sees the capture adapter as a camera.
        </p>
        <p>
          On the monitor choose <b>Wired input</b> and pick the capture device; every monitoring tool works on it. On
          the iPhone use an app with clean HDMI output, or CAMLINK’s Camera in <b>Clean screen</b> mode with screen
          mirroring. The picture is then the phone’s mirrored screen, not a native sensor feed.
        </p>
      </Mode>
    </Sheet>
  );
}
