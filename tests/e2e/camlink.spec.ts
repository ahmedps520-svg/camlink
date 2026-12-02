import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createSocket } from 'node:dgram';
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import sharp from 'sharp';
import { serveBuild, startRelay, type Relay, type StaticSite } from './support/servers';

/**
 * End-to-end tests of the real application.
 *
 * Nothing is mocked: the production build is served from a sub-path the way
 * GitHub Pages serves it, signaling goes through the real relay server, and two
 * separate Chromium processes negotiate a real WebRTC connection and exchange
 * real encoded video. Chromium's fake capture device stands in for the camera.
 */

let site: StaticSite;
let relay: Relay;
const browsers: Browser[] = [];
const workDir = mkdtempSync(join(tmpdir(), 'camlink-e2e-'));

const WEBRTC_FLAGS = [
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  // Both peers live on this machine; allow them to connect over loopback with plain addresses.
  '--allow-loopback-in-peer-connection',
  '--disable-features=WebRtcHideLocalIpsWithMdns',
  '--autoplay-policy=no-user-gesture-required',
];

test.beforeAll(async () => {
  [site, relay] = await Promise.all([serveBuild('/camlink/'), startRelay()]);
});

test.afterAll(async () => {
  relay?.stop();
  await site?.close();
});

test.afterEach(async () => {
  for (const browser of browsers.splice(0)) await browser.close().catch(() => undefined);
});

async function launch(extraArgs: string[] = []): Promise<Browser> {
  const browser = await chromium.launch({ args: [...WEBRTC_FLAGS, ...extraArgs] });
  browsers.push(browser);
  return browser;
}

function watch(page: Page, name: string, errors: string[]): void {
  page.on('pageerror', (err) => errors.push(`${name}: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/wake lock|Wake Lock|favicon/i.test(msg.text())) errors.push(`${name}: ${msg.text()}`);
  });
}

interface MonitorHandle {
  context: BrowserContext;
  page: Page;
  errors: string[];
}

/** Opens the monitor and points it at the test relay through the Settings override (as a user would). */
async function openMonitor(browser: Browser, viewport = { width: 1180, height: 820 }): Promise<MonitorHandle> {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  await context.addInitScript((config) => {
    if (!localStorage.getItem('camlink.relays')) localStorage.setItem('camlink.relays', config);
  }, `relay:${relay.url}`);
  const page = await context.newPage();
  const errors: string[] = [];
  watch(page, 'monitor', errors);
  await page.goto(`${site.url}#/monitor`);
  return { context, page, errors };
}

async function pairingUrl(page: Page): Promise<string> {
  const input = page.getByTestId('pairing-url');
  await expect(input).toHaveValue(/#\/camera\?p=[A-Za-z0-9_-]{39,}/);
  await expect(page.getByTestId('relay-status')).toContainText('1/1 relays online');
  return input.inputValue();
}

interface CameraHandle {
  context: BrowserContext;
  page: Page;
  errors: string[];
}

/** Opens a camera page. A modest stored format keeps software encoding fast enough for CI machines. */
async function openCamera(browser: Browser, url: string, options: { mode?: { width: number; height: number; fps: number } | null } = {}): Promise<CameraHandle> {
  const context = await browser.newContext({ viewport: { width: 844, height: 390 } });
  const mode = options.mode === undefined ? { width: 1280, height: 720, fps: 30 } : options.mode;
  if (mode) {
    await context.addInitScript((value) => {
      if (!localStorage.getItem('camlink.camera.mode')) localStorage.setItem('camlink.camera.mode', value);
    }, JSON.stringify(mode));
  }
  const page = await context.newPage();
  const errors: string[] = [];
  watch(page, 'camera', errors);
  await page.goto(url);
  return { context, page, errors };
}

async function enableCamera(page: Page): Promise<void> {
  const button = page.getByTestId('enable-camera');
  // The intro is skipped when the browser already holds camera permission.
  if (await button.isVisible().catch(() => false)) await button.click();
}

async function expectLive(monitor: Page): Promise<void> {
  await expect(monitor.getByTestId('monitor-live')).toHaveAttribute('data-has-video', 'true', { timeout: 60_000 });
  await expect(monitor.getByTestId('monitor-live')).toHaveAttribute('data-phase', 'live');
}

/** Shows the auto-hiding controls again, the way a tap on the picture would. */
async function wake(page: Page): Promise<void> {
  const rail = page.getByTestId('tool-rail');
  if ((await rail.getAttribute('aria-hidden')) === 'true') await page.getByTestId('viewer').click({ position: { x: 40, y: 200 } });
  await expect(rail).toHaveAttribute('aria-hidden', 'false');
}

async function videoState(page: Page) {
  return page.getByTestId('monitor-video').evaluate((el) => {
    const video = el as HTMLVideoElement;
    return { width: video.videoWidth, height: video.videoHeight, time: video.currentTime, paused: video.paused };
  });
}

/** Counts pixels of a screenshot that satisfy a predicate. */
async function countPixels(png: Buffer, predicate: (r: number, g: number, b: number) => boolean): Promise<number> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let count = 0;
  for (let i = 0; i < data.length; i += info.channels) if (predicate(data[i]!, data[i + 1]!, data[i + 2]!)) count++;
  return count;
}

test('the app shell works from a GitHub Pages style sub-path and offline', async () => {
  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  const page = await context.newPage();
  const failed: string[] = [];
  page.on('requestfailed', (req) => failed.push(req.url()));
  page.on('response', (res) => {
    if (res.status() >= 400) failed.push(`${res.status()} ${res.url()}`);
  });

  await page.goto(site.url);
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page.getByTestId('role-monitor')).toBeVisible();
  await expect(page.getByTestId('role-camera')).toBeVisible();

  // Every asset, the manifest and the icons resolve relative to the sub-path.
  const manifestHref = await page.locator('link[rel=manifest]').getAttribute('href');
  const manifest = await page.evaluate(async (href) => (await fetch(href!)).json(), manifestHref);
  expect(manifest.display).toBe('standalone');
  expect(manifest.start_url).toBe('./');
  for (const icon of manifest.icons as Array<{ src: string }>) {
    const status = await page.evaluate(async (src) => (await fetch(src)).status, icon.src);
    expect(status, `icon ${icon.src}`).toBe(200);
  }
  expect(await page.evaluate(async () => (await fetch('apple-touch-icon.png')).status)).toBe(200);
  expect(failed).toEqual([]);

  // The service worker takes control of the sub-path scope and serves the shell with the network gone.
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  expect(scope).toBe(site.url);
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.getByTestId('home-guide').click();
  await expect(page.getByTestId('guide-sheet')).toContainText('Direct USB cable');
  await context.setOffline(false);
});

test('the camera scans the QR code on the monitor and the live picture appears', async () => {
  const monitorBrowser = await launch();
  const monitor = await openMonitor(monitorBrowser);
  await pairingUrl(monitor.page);

  // Photograph the monitor's QR code and play that photo as the camera's video feed.
  const qr = await monitor.page.getByRole('img', { name: 'Pairing QR code' }).screenshot();
  const frame = await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#7a7a7a' } })
    .composite([{ input: await sharp(qr).resize(520, 520).toBuffer(), gravity: 'centre' }])
    .jpeg({ quality: 92 })
    .toBuffer();
  const feed = join(workDir, 'qr-feed.mjpeg');
  writeFileSync(feed, frame);

  const cameraBrowser = await launch([`--use-file-for-fake-video-capture=${feed}`]);
  const camera = await openCamera(cameraBrowser, `${site.url}#/camera`, { mode: null });
  await expect(camera.page.getByTestId('camera-intro')).toBeVisible();
  await enableCamera(camera.page);

  // No link was pasted: the only way in is to decode the QR code from the video.
  await expectLive(monitor.page);
  await expect(camera.page.getByTestId('stream-view')).toHaveAttribute('data-phase', 'live');

  const first = await videoState(monitor.page);
  expect(first.width).toBeGreaterThan(0);
  expect(first.paused).toBe(false);
  await monitor.page.waitForTimeout(1500);
  expect((await videoState(monitor.page)).time).toBeGreaterThan(first.time);

  // The HUD reports what is actually being decoded.
  await wake(monitor.page);
  await expect(monitor.page.getByTestId('hud-status')).toHaveText('LIVE');
  await expect(monitor.page.getByTestId('hud-res')).toContainText(`${first.width}×${first.height}`);
  await expect(monitor.page.getByTestId('hud-rate')).toContainText(/\d+(\.\d+)? (kb|Mb)\/s/);
  await expect.poll(async () => Number((await monitor.page.getByTestId('hud-fps').innerText()).replace(/\D+/g, ' ').trim().split(' ')[0])).toBeGreaterThan(0);
  await expect(monitor.page.getByTestId('hud-link')).toContainText('LAN');

  // The pairing token never stays in the camera's address bar.
  expect(camera.page.url()).not.toContain('p=');
  expect(monitor.errors).toEqual([]);
  expect(camera.errors).toEqual([]);
});

test('monitoring tools, remote camera control, recording, disconnect and re-pair', async () => {
  const monitorBrowser = await launch();
  const cameraBrowser = await launch();
  const monitor = await openMonitor(monitorBrowser);
  const firstUrl = await pairingUrl(monitor.page);

  // Opening the pairing link directly is what scanning with the iPhone Camera app does.
  const camera = await openCamera(cameraBrowser, firstUrl);
  await enableCamera(camera.page);
  await expectLive(monitor.page);
  const page = monitor.page;

  // --- framing aids ---
  await wake(page);
  await page.getByTestId('tool-grid').click();
  await page.getByTestId('tool-cross').click();
  await page.getByTestId('tool-guide').click();
  await expect(page.getByTestId('guides')).toBeVisible();
  await expect(page.getByTestId('crosshair')).toBeVisible();
  await page.getByTestId('tool-grid').click();
  await page.getByTestId('tool-cross').click();
  await page.getByTestId('tool-guide').click();
  await expect(page.getByTestId('guides')).toHaveCount(0);

  // --- focus peaking: the test pattern is green, so red pixels can only come from the peaking overlay ---
  const isPeakRed = (r: number, g: number, b: number) => r > 200 && g < 110 && b < 110;
  const viewer = page.getByTestId('viewer');
  expect(await countPixels(await viewer.screenshot(), isPeakRed)).toBe(0);
  await wake(page);
  await page.getByTestId('tool-peaking').click();
  await expect.poll(async () => countPixels(await viewer.screenshot(), isPeakRed), { timeout: 15_000 }).toBeGreaterThan(200);
  await wake(page);
  await page.getByTestId('tool-peaking').click();
  await expect.poll(async () => countPixels(await viewer.screenshot(), isPeakRed)).toBe(0);

  // --- zebras at 70 %: stripes appear over the brightest parts of the pattern ---
  await wake(page);
  await page.getByTestId('tool-options').click();
  await page.getByRole('radiogroup', { name: 'Zebra threshold' }).getByRole('radio', { name: '70%' }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  const isStripe = (r: number, g: number, b: number) => r < 40 && g < 70 && b < 40;
  const darkBefore = await countPixels(await page.screenshot({ clip: await clipOf(page, 0.2, 0.2, 0.6, 0.6) }), isStripe);
  await wake(page);
  await page.getByTestId('tool-zebra').click();
  await expect
    .poll(async () => countPixels(await page.screenshot({ clip: await clipOf(page, 0.2, 0.2, 0.6, 0.6) }), isStripe), { timeout: 15_000 })
    .toBeGreaterThan(darkBefore + 300);
  await wake(page);
  await page.getByTestId('tool-zebra').click();

  // --- histogram draws real data ---
  await wake(page);
  await page.getByTestId('tool-histogram').click();
  await expect
    .poll(() =>
      page
        .getByTestId('histogram')
        .locator('canvas')
        .evaluate((el) => {
          const canvas = el as HTMLCanvasElement;
          const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
          let painted = 0;
          for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) painted++;
          return painted;
        }),
    )
    .toBeGreaterThan(100);
  await wake(page);
  await page.getByTestId('tool-histogram').click();

  // --- zoom is view-only and resets; rotation swaps the on-screen aspect ---
  const box = (await viewer.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -900);
  await expect(page.getByTestId('zoom-badge')).toContainText('×');
  await wake(page);
  await page.getByTestId('tool-zoom-reset').click();
  await expect(page.getByTestId('zoom-badge')).toHaveCount(0);

  const before = (await page.getByTestId('monitor-video').boundingBox())!;
  expect(before.width).toBeGreaterThan(before.height);
  await wake(page);
  await page.getByTestId('tool-rotate').click();
  await expect.poll(async () => {
    const rotated = (await page.getByTestId('monitor-video').boundingBox())!;
    return rotated.height > rotated.width;
  }).toBe(true);
  await wake(page);
  for (let i = 0; i < 3; i++) await page.getByTestId('tool-rotate').click();

  // --- fit shows the whole frame; fill covers the screen and crops; mirror flips the display ---
  const stageBox = (await viewer.boundingBox())!;
  const fitted = (await page.getByTestId('monitor-video').boundingBox())!;
  expect(fitted.width).toBeLessThanOrEqual(stageBox.width + 1);
  expect(fitted.height).toBeLessThanOrEqual(stageBox.height + 1);
  await wake(page);
  await page.getByTestId('tool-fit').click();
  await expect.poll(async () => {
    const filled = (await page.getByTestId('monitor-video').boundingBox())!;
    return filled.width >= stageBox.width - 1 && filled.height >= stageBox.height - 1;
  }).toBe(true);
  await wake(page);
  await page.getByTestId('tool-fit').click();
  await wake(page);
  await page.getByTestId('tool-mirror').click();
  await expect.poll(() => page.getByTestId('monitor-video').evaluate((el) => new DOMMatrix(getComputedStyle(el.parentElement!).transform).a)).toBeLessThan(0);
  await wake(page);
  await page.getByTestId('tool-mirror').click();
  await expect.poll(() => page.getByTestId('monitor-video').evaluate((el) => new DOMMatrix(getComputedStyle(el.parentElement!).transform).a)).toBeGreaterThan(0);

  // --- remote control: change the camera's format from the monitor and see it arrive ---
  await wake(page);
  await expect(page.getByTestId('hud-res')).toContainText('1280×720');
  await page.getByTestId('tool-remote').click();
  const remote = page.getByTestId('remote-sheet');
  await expect(remote.getByTestId('camera-controls')).toBeVisible();
  await remote.getByRole('radiogroup', { name: 'Resolution' }).getByRole('radio', { name: '480p' }).click();
  await expect(remote.getByTestId('format-actual')).toContainText('640×480', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await wake(page);
  await expect(page.getByTestId('hud-res')).toContainText('640×480', { timeout: 20_000 });
  await expect(camera.page.getByTestId('stream-view')).toHaveAttribute('data-phase', 'live');

  // --- codec: chosen on the monitor, renegotiated, and the HUD shows what is really decoded ---
  await expect(page.getByTestId('hud-codec')).toContainText('H.264');
  await wake(page);
  await page.getByTestId('tool-remote').click();
  await remote.getByRole('radiogroup', { name: 'Codec' }).getByRole('radio', { name: 'VP9' }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('hud-codec')).toContainText('VP9', { timeout: 30_000 });
  await expectLive(page);
  await wake(page);
  await page.getByTestId('tool-remote').click();
  await remote.getByRole('radiogroup', { name: 'Codec' }).getByRole('radio', { name: 'Auto' }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('hud-codec')).toContainText('H.264', { timeout: 30_000 });
  await expectLive(page);

  // --- recording: a real file comes out, and the camera shows a tally while it runs ---
  await wake(page);
  await page.getByTestId('tool-record').click();
  await expect(page.getByTestId('hud-rec')).toBeVisible();
  await expect(camera.page.getByTestId('tally')).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(3000);
  await wake(page);
  await page.getByTestId('tool-record').click();
  await expect(page.getByTestId('clip-card')).toBeVisible();
  await expect(camera.page.getByTestId('tally')).toHaveCount(0, { timeout: 10_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('clip-save').click()]);
  expect(download.suggestedFilename()).toMatch(/^camlink-.*\.(webm|mp4)$/);
  const saved = join(workDir, download.suggestedFilename());
  await download.saveAs(saved);
  expect(statSync(saved).size).toBeGreaterThan(20_000);

  // --- camera-side standby keeps streaming ---
  const cam = camera.page;
  if ((await cam.getByTestId('camera-rail').evaluate((el) => getComputedStyle(el).opacity)) === '0') {
    await cam.getByRole('button', { name: 'Show controls' }).click();
  }
  await cam.getByTestId('cam-standby').click();
  await expect(cam.getByTestId('standby')).toBeVisible();
  const t0 = (await videoState(page)).time;
  await page.waitForTimeout(1500);
  expect((await videoState(page)).time).toBeGreaterThan(t0);
  await cam.getByTestId('standby').click();
  await expect(cam.getByTestId('standby')).toHaveCount(0);

  // --- disconnect from the monitor: both sides reset, and the old code is dead ---
  await wake(page);
  await page.getByTestId('tool-disconnect').click();
  await expect(page.getByTestId('pairing-panel')).toBeVisible();
  const secondUrl = await pairingUrl(page);
  expect(secondUrl).not.toBe(firstUrl);
  await expect(cam.getByTestId('scanner')).toBeVisible({ timeout: 15_000 });
  await expect(cam.getByTestId('scanner')).toContainText('The monitor ended the session');

  // --- re-pair by pasting the new link ---
  await cam.getByTestId('paste-open').click();
  await cam.getByTestId('paste-input').fill(secondUrl);
  await cam.getByTestId('paste-submit').click();
  await expectLive(page);

  expect(monitor.errors).toEqual([]);
  expect(camera.errors).toEqual([]);
});

/** A clip rectangle given as fractions of the viewer. */
async function clipOf(page: Page, x: number, y: number, w: number, h: number) {
  const box = (await page.getByTestId('viewer').boundingBox())!;
  return { x: box.x + box.width * x, y: box.y + box.height * y, width: box.width * w, height: box.height * h };
}

test('a paired session is closed to everyone else, and bad codes are explained', async () => {
  const monitorBrowser = await launch();
  const cameraBrowser = await launch();
  const intruderBrowser = await launch();
  const monitor = await openMonitor(monitorBrowser);
  const url = await pairingUrl(monitor.page);

  const camera = await openCamera(cameraBrowser, url);
  await enableCamera(camera.page);
  await expectLive(monitor.page);

  // Someone else who photographed the same QR code cannot get in once it has been used.
  const intruder = await openCamera(intruderBrowser, url);
  await enableCamera(intruder.page);
  await expect(intruder.page.getByTestId('join-failure')).toBeVisible({ timeout: 60_000 });
  await expect(intruder.page.getByTestId('join-failure')).toContainText(/did not answer|already has a camera/);
  await expect(monitor.page.getByTestId('monitor-live')).toHaveAttribute('data-phase', 'live');

  // Text that is not a pairing code at all.
  await intruder.page.getByRole('button', { name: 'Scan again' }).click();
  await intruder.page.getByTestId('paste-open').click();
  await intruder.page.getByTestId('paste-input').fill('https://example.com/not-a-pairing-code');
  await intruder.page.getByTestId('paste-submit').click();
  await expect(intruder.page.getByTestId('join-failure')).toContainText('Not a CAMLINK code');

  // A well-formed code that no monitor is showing (random secret).
  const bogus = `${site.url}#/camera?p=${Buffer.concat([Buffer.from([1]), Buffer.alloc(16, 7), Buffer.from([0xff, 0xff, 0xff, 0xf0]), Buffer.alloc(8, 9)]).toString('base64url')}`;
  await intruder.page.getByRole('button', { name: 'Scan again' }).click();
  await intruder.page.getByTestId('paste-open').click();
  await intruder.page.getByTestId('paste-input').fill(bogus);
  await intruder.page.getByTestId('paste-submit').click();
  await expect(intruder.page.getByTestId('join-failure')).toContainText('The monitor did not answer', { timeout: 60_000 });

  // The legitimate stream was never disturbed.
  const t0 = (await videoState(monitor.page)).time;
  await monitor.page.waitForTimeout(1200);
  expect((await videoState(monitor.page)).time).toBeGreaterThan(t0);
});

test('the link recovers when either page reloads and survives a signaling outage', async () => {
  const monitorBrowser = await launch();
  const cameraBrowser = await launch();
  const monitor = await openMonitor(monitorBrowser);
  const url = await pairingUrl(monitor.page);
  const camera = await openCamera(cameraBrowser, url);
  await enableCamera(camera.page);
  await expectLive(monitor.page);

  // Signaling goes away: the peer-to-peer video must not care.
  relay.stop();
  const t0 = (await videoState(monitor.page)).time;
  await monitor.page.waitForTimeout(3000);
  expect((await videoState(monitor.page)).time).toBeGreaterThan(t0 + 1.5);
  await expect(monitor.page.getByTestId('monitor-live')).toHaveAttribute('data-phase', 'live');
  await relay.restart();

  // iOS routinely discards a background page. Reloading the camera must resume without re-pairing.
  await camera.page.reload();
  await enableCamera(camera.page);
  await expect(camera.page.getByTestId('stream-view')).toHaveAttribute('data-phase', 'live', { timeout: 60_000 });
  await expectLive(monitor.page);
  const t1 = (await videoState(monitor.page)).time;
  await monitor.page.waitForTimeout(1200);
  expect((await videoState(monitor.page)).time).toBeGreaterThan(t1);

  // Same for the monitor.
  await monitor.page.reload();
  await expectLive(monitor.page);
  await expect(camera.page.getByTestId('stream-view')).toHaveAttribute('data-phase', 'live', { timeout: 30_000 });

  // Ending the session from the camera returns the monitor to a fresh code.
  const cam = camera.page;
  if ((await cam.getByTestId('camera-rail').evaluate((el) => getComputedStyle(el).opacity)) === '0') {
    await cam.getByRole('button', { name: 'Show controls' }).click();
  }
  await cam.getByTestId('cam-disconnect').click();
  await expect(monitor.page.getByTestId('pairing-panel')).toBeVisible({ timeout: 20_000 });
  expect(await pairingUrl(monitor.page)).not.toBe(url);
});

test('wired input shows a local capture device with the monitoring tools', async () => {
  const browser = await launch();
  const monitor = await openMonitor(browser);
  await pairingUrl(monitor.page);
  await monitor.page.getByTestId('wired-input').click();
  const view = monitor.page.getByTestId('wired-input-view');
  await expect(view).toBeVisible();
  await expect(view).toContainText('Wired input');
  await expect.poll(async () => (await videoState(monitor.page)).width, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(view).toContainText('no network');

  await wake(monitor.page);
  await monitor.page.getByTestId('tool-grid').click();
  await expect(monitor.page.getByTestId('guides')).toBeVisible();
  await monitor.page.getByTestId('tool-grid').click();

  // The capture device and its format can be chosen, and the read-back shows what it delivers.
  await wake(monitor.page);
  await monitor.page.getByTestId('tool-source').click();
  const source = monitor.page.getByTestId('wired-source-sheet');
  await expect(source).toContainText('fake_device_0');
  await source.getByRole('radiogroup', { name: 'Resolution' }).getByRole('radio', { name: '720p', exact: true }).click();
  await expect(source.getByTestId('format-actual')).toContainText('1280×720', { timeout: 20_000 });
  await monitor.page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect.poll(async () => (await videoState(monitor.page)).width).toBe(1280);

  await wake(monitor.page);
  await monitor.page.getByTestId('tool-disconnect').click();
  await expect(monitor.page.getByTestId('pairing-panel')).toBeVisible();
  expect(monitor.errors).toEqual([]);
});

// ---------- network fault injection ----------

interface Firewall {
  /** Applies the rules. Returns false if any could not be installed. */
  block(): boolean;
  unblock(): void;
}

/**
 * Cuts every network path between the two browsers, the way a Wi-Fi dropout
 * does, while leaving signaling alone (it normally rides a different path).
 *
 *  - All outgoing UDP is dropped, whatever the destination. Dropping only UDP
 *    between local addresses is not enough on a machine with internet access:
 *    the browsers also hold a path through their public address, and WebRTC
 *    moves to it without missing a frame.
 *  - TCP between this machine's own addresses is dropped too, because WebRTC
 *    falls back to TCP candidates when UDP disappears. The site and relay
 *    ports are exempt.
 *
 * Returns null where the firewall cannot be controlled at all.
 */
function linkFirewall(keepTcpPorts: number[]): Firewall | null {
  // Root can call the firewall directly; CI runners get there through passwordless sudo.
  const isRoot = process.getuid?.() === 0;
  const run = (tool: string, args: string[]) =>
    isRoot ? execFileSync(tool, args, { stdio: 'pipe' }) : execFileSync('sudo', ['-n', tool, ...args], { stdio: 'pipe' });
  try {
    run('iptables', ['-L', 'OUTPUT', '-n']);
  } catch {
    return null;
  }

  const v4: string[] = [];
  const v6: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const info of list ?? []) (info.family === 'IPv4' ? v4 : v6).push(info.address.split('%')[0]!);
  }
  const tag = ['-m', 'comment', '--comment', 'camlink-e2e'];
  type Rule = { tool: string; args: string[]; required: boolean };
  const rulesFor = (tool: string, addresses: string[], required: boolean): Rule[] => [
    { tool, args: ['OUTPUT', '-p', 'udp', ...tag, '-j', 'DROP'], required },
    ...addresses.map((address) => ({ tool, args: ['OUTPUT', '-p', 'tcp', '-d', address, ...tag, '-j', 'DROP'], required })),
    // Inserted last, so it sits on top of the chain: traffic to or from the service ports passes.
    { tool, args: ['OUTPUT', '-p', 'tcp', '-m', 'multiport', '--ports', keepTcpPorts.join(','), ...tag, '-j', 'ACCEPT'], required },
  ];
  // IPv6 filtering is optional equipment; IPv4 is what the test depends on.
  const rules = [...rulesFor('iptables', v4, true), ...rulesFor('ip6tables', v6, false)];
  const applied: Rule[] = [];
  return {
    block() {
      let ok = true;
      for (const rule of rules) {
        try {
          run(rule.tool, ['-I', ...rule.args]);
          applied.push(rule);
        } catch {
          if (rule.required) ok = false;
        }
      }
      return ok;
    },
    unblock() {
      for (const rule of applied.splice(0).toReversed()) {
        try {
          run(rule.tool, ['-D', ...rule.args]);
        } catch {
          /* already removed */
        }
      }
    },
  };
}

/** True if a UDP datagram sent to this machine's own address still arrives. */
function udpStillFlows(address: string, family: 'udp4' | 'udp6'): Promise<boolean> {
  return new Promise((resolve) => {
    const receiver = createSocket(family);
    const sender = createSocket(family);
    const finish = (flows: boolean) => {
      clearTimeout(timer);
      receiver.close();
      sender.close();
      resolve(flows);
    };
    const timer = setTimeout(() => finish(false), 500);
    receiver.on('error', () => finish(false));
    sender.on('error', () => finish(false));
    receiver.on('message', () => finish(true));
    receiver.bind(0, address, () => {
      sender.send(Buffer.from('probe'), receiver.address().port, address, (err) => {
        if (err) finish(false);
      });
    });
  });
}

/**
 * Proves the outage can actually be produced on this machine before relying on
 * it. A fault that is not injected would make the test pass or fail for the
 * wrong reason.
 */
async function firewallIsEffective(firewall: Firewall): Promise<boolean> {
  if (!(await udpStillFlows('127.0.0.1', 'udp4'))) return false; // the probe itself does not work here
  const installed = firewall.block();
  try {
    if (!installed) return false;
    if (await udpStillFlows('127.0.0.1', 'udp4')) return false;
    const hasV6 = Object.values(networkInterfaces()).some((list) => list?.some((info) => info.address === '::1'));
    if (hasV6 && (await udpStillFlows('::1', 'udp6'))) return false;
    return true;
  } finally {
    firewall.unblock();
  }
}

test('a network dropout is detected, reported, and healed without re-pairing', async () => {
  const firewall = linkFirewall([Number(new URL(site.url).port), Number(new URL(relay.url).port)]);
  test.skip(firewall === null, 'needs permission to add firewall rules');
  test.skip(!(await firewallIsEffective(firewall!)), 'firewall rules do not cut local traffic on this machine');

  const monitorBrowser = await launch();
  const cameraBrowser = await launch();
  const monitor = await openMonitor(monitorBrowser);
  const url = await pairingUrl(monitor.page);
  const camera = await openCamera(cameraBrowser, url);
  await enableCamera(camera.page);
  await expectLive(monitor.page);
  const live = monitor.page.getByTestId('monitor-live');

  expect(firewall!.block()).toBe(true);
  try {
    // The monitor notices on its own and says so, instead of showing a frozen picture as if it were live.
    await expect(live).toHaveAttribute('data-phase', 'reconnecting', { timeout: 30_000 });
    await expect(monitor.page.getByTestId('overlay-reconnecting')).toContainText('Signal lost');
    await expect(camera.page.getByTestId('stream-view')).toHaveAttribute('data-phase', 'reconnecting', { timeout: 30_000 });
    // Stay down long enough that a plain wait would not recover: restarts must be attempted and fail.
    await monitor.page.waitForTimeout(6000);
    await expect(live).toHaveAttribute('data-phase', 'reconnecting');
    // Signaling is untouched, which is what lets the two sides negotiate their way back.
    await monitor.page.getByRole('button', { name: 'Diagnostics' }).click();
    await expect(monitor.page.getByTestId('diagnostics-sheet')).toContainText('online');
    await monitor.page.getByRole('button', { name: 'Close', exact: true }).click();
  } finally {
    firewall!.unblock();
  }

  // The network is back. No user action: the same session comes back with moving pictures.
  await expect(live).toHaveAttribute('data-phase', 'live', { timeout: 60_000 });
  await expect(live).toHaveAttribute('data-has-video', 'true', { timeout: 30_000 });
  await expect(camera.page.getByTestId('stream-view')).toHaveAttribute('data-phase', 'live', { timeout: 30_000 });
  await expect(monitor.page.getByTestId('overlay-reconnecting')).toHaveCount(0);
  const t0 = (await videoState(monitor.page)).time;
  await monitor.page.waitForTimeout(1500);
  expect((await videoState(monitor.page)).time).toBeGreaterThan(t0);
  await expect(monitor.page.getByTestId('pairing-panel')).toHaveCount(0);
});

test('pairing codes rotate, and a rotated-out code no longer works', async () => {
  const monitorBrowser = await launch();
  const cameraBrowser = await launch();
  const monitor = await openMonitor(monitorBrowser);
  // Let the monitor's clock be moved, so three minutes pass in a moment.
  await monitor.page.clock.install();
  await monitor.page.reload();
  const first = await pairingUrl(monitor.page);
  await expect(monitor.page.getByTestId('pairing-countdown')).toHaveText(/0[23]:\d\d/);

  // Just before expiry the code is replaced by a new one.
  await monitor.page.clock.fastForward(170_000);
  await expect.poll(() => monitor.page.getByTestId('pairing-url').inputValue(), { timeout: 20_000 }).not.toBe(first);
  const second = await pairingUrl(monitor.page);
  // After a short grace period the monitor stops listening for the old code altogether.
  await monitor.page.clock.fastForward(25_000);

  const camera = await openCamera(cameraBrowser, first);
  await enableCamera(camera.page);
  await expect(camera.page.getByTestId('join-failure')).toBeVisible({ timeout: 60_000 });
  await expect(camera.page.getByTestId('join-failure')).toContainText(/did not answer|expired/);
  await expect(monitor.page.getByTestId('pairing-panel')).toBeVisible();

  // The code currently on screen works.
  await camera.page.getByRole('button', { name: 'Scan again' }).click();
  await camera.page.getByTestId('paste-open').click();
  await camera.page.getByTestId('paste-input').fill(second);
  await camera.page.getByTestId('paste-submit').click();
  await expectLive(monitor.page);
});

test('the monitor says why the picture stopped when the camera app goes to the background', async () => {
  const monitorBrowser = await launch();
  const cameraBrowser = await launch();
  const monitor = await openMonitor(monitorBrowser);
  const url = await pairingUrl(monitor.page);
  const camera = await openCamera(cameraBrowser, url);
  await enableCamera(camera.page);
  await expectLive(monitor.page);

  // What iOS does when the user leaves the app: the page becomes hidden.
  const setVisibility = (state: 'hidden' | 'visible') =>
    camera.page.evaluate((value) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => value === 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);

  await setVisibility('hidden');
  await expect(monitor.page.getByTestId('overlay-paused')).toContainText('in the background on the iPhone', { timeout: 15_000 });
  await expect(monitor.page.getByTestId('alert-banner')).toContainText('background');

  await setVisibility('visible');
  await expect(monitor.page.getByTestId('overlay-paused')).toHaveCount(0, { timeout: 15_000 });
  await expect(monitor.page.getByTestId('monitor-live')).toHaveAttribute('data-phase', 'live');
});

test('unreachable signaling is reported instead of waiting forever', async () => {
  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  // Nothing listens on this port.
  await context.addInitScript(() => localStorage.setItem('camlink.relays', 'relay:ws://127.0.0.1:9'));
  const page = await context.newPage();
  await page.goto(`${site.url}#/monitor`);
  await expect(page.getByTestId('relay-status')).toContainText('0/1 relays online');
  await expect(page.getByTestId('pairing-panel')).toContainText('No signaling relay is reachable', { timeout: 20_000 });

  // A camera given that code learns the same thing, quickly and in plain words.
  const link = await page.getByTestId('pairing-url').inputValue();
  const cameraBrowser = await launch();
  const camera = await openCamera(cameraBrowser, link);
  await enableCamera(camera.page);
  await expect(camera.page.getByTestId('join-failure')).toContainText('No signaling relay is reachable', { timeout: 60_000 });

  // Settings can put it right: back to the working relay, pairing restarts by itself.
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel('Signaling relays').fill(`relay:${relay.url}`);
  await page.getByRole('button', { name: 'Save and restart pairing' }).click();
  await expect(page.getByTestId('relay-status')).toContainText('1/1 relays online', { timeout: 20_000 });
});

test('pinch and double-tap zoom work on a touch screen without touching the stream', async () => {
  const monitorBrowser = await launch();
  const cameraBrowser = await launch();
  // A tablet-like context: touch input, no mouse.
  const context = await monitorBrowser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true });
  await context.addInitScript((config) => localStorage.setItem('camlink.relays', config), `relay:${relay.url}`);
  const page = await context.newPage();
  await page.goto(`${site.url}#/monitor`);
  const url = await pairingUrl(page);
  const camera = await openCamera(cameraBrowser, url);
  await enableCamera(camera.page);
  await expectLive(page);
  const sizeBefore = await videoState(page);

  const box = (await page.getByTestId('viewer').boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const cdp = await context.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: Array<[number, number]>) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });

  // Two fingers moving apart.
  await touch('touchStart', [[cx - 40, cy], [cx + 40, cy]]);
  for (let spread = 60; spread <= 200; spread += 20) await touch('touchMove', [[cx - spread, cy], [cx + spread, cy]]);
  await touch('touchEnd', []);
  await expect(page.getByTestId('zoom-badge')).toContainText(/[3-9]\.\d×|10\.0×/);
  const zoomed = (await page.getByTestId('monitor-video').boundingBox())!;
  expect(zoomed.width).toBeGreaterThan(box.width * 2);

  // One finger drags the magnified picture.
  await touch('touchStart', [[cx, cy]]);
  for (let dx = 20; dx <= 160; dx += 20) await touch('touchMove', [[cx + dx, cy]]);
  await touch('touchEnd', []);
  expect((await page.getByTestId('monitor-video').boundingBox())!.x).toBeGreaterThan(zoomed.x + 100);

  // Double tap returns to the full picture; a second double tap punches in.
  await page.touchscreen.tap(cx, cy);
  await page.touchscreen.tap(cx, cy);
  await expect(page.getByTestId('zoom-badge')).toHaveCount(0);
  await page.waitForTimeout(450);
  await page.touchscreen.tap(cx - 150, cy - 80);
  await page.touchscreen.tap(cx - 150, cy - 80);
  await expect(page.getByTestId('zoom-badge')).toContainText('2.5×');

  // Magnifying the view changed nothing about what is received.
  const sizeAfter = await videoState(page);
  expect([sizeAfter.width, sizeAfter.height]).toEqual([sizeBefore.width, sizeBefore.height]);
  await expect(camera.page.getByTestId('stream-view')).toHaveAttribute('data-phase', 'live');
});

test('camera problems are explained: permission refused, and no camera at all', async () => {
  // Headless Chromium cannot show a permission prompt to refuse, so the refusal itself is
  // reproduced: getUserMedia rejects exactly as it does when the user taps "Don't Allow".
  const refusing = await chromium.launch({ args: WEBRTC_FLAGS });
  browsers.push(refusing);
  const context = await refusing.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  });
  const denied = await context.newPage();
  await denied.goto(`${site.url}#/camera`);
  await denied.getByTestId('enable-camera').click();
  await expect(denied.getByTestId('camera-error')).toContainText('Camera access is blocked');
  await expect(denied.getByTestId('camera-error')).toContainText('Website Settings');
  await expect(denied.getByTestId('enable-camera')).toHaveText('Try again');

  // A machine with no capture device at all: the browser's own, unmodified answer.
  const bare = await chromium.launch();
  browsers.push(bare);
  const none = await (await bare.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await none.goto(`${site.url}#/camera`);
  await none.getByTestId('enable-camera').click();
  await expect(none.getByTestId('camera-error')).toContainText('No camera found');
});

test('with a TURN server and "relay only", the video is relayed and labelled as such', async () => {
  // A real TURN server (RFC 5766) on this machine, with long-term credentials.
  const Turn = createRequire(import.meta.url)('node-turn') as new (options: Record<string, unknown>) => { start(): void; stop(): void };
  const turnPort = 23000 + Math.floor(Math.random() * 20000);
  const turn = new Turn({
    listeningPort: turnPort,
    listeningIps: ['127.0.0.1'],
    relayIps: ['127.0.0.1'],
    authMech: 'long-term',
    credentials: { camlink: 'relay-secret' },
    debugLevel: 'OFF',
  });
  turn.start();
  try {
    const monitorBrowser = await launch();
    const cameraBrowser = await launch();
    const monitor = await openMonitor(monitorBrowser);
    await pairingUrl(monitor.page);
    await expect(monitor.page.getByTestId('pairing-panel')).toContainText('STUN, no relay fallback');

    // Configure TURN the way a user would, on the monitor only.
    const page = monitor.page;
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel('TURN server URLs').fill(`turn:127.0.0.1:${turnPort}?transport=udp`);
    await page.getByLabel('TURN username').fill('camlink');
    await page.getByLabel('TURN credential').fill('relay-secret');
    await page.getByRole('switch', { name: 'Relay only' }).click();
    await page.getByRole('button', { name: 'Save and restart pairing' }).click();
    await expect(page.getByTestId('pairing-panel')).toContainText('TURN relay only');
    const url = await pairingUrl(page);

    // The camera was told nothing about TURN: the details reach it inside the encrypted handshake.
    const camera = await openCamera(cameraBrowser, url);
    await enableCamera(camera.page);
    await expectLive(page);

    await wake(page);
    await expect(page.getByTestId('hud-link')).toContainText('RELAY');
    await page.getByTestId('tool-info').click();
    await expect(page.getByTestId('diagnostics-sheet')).toContainText('Relayed · TURN');
    await expect(page.getByTestId('diagnostics-sheet')).toContainText('relay ↔ relay');
    await expect(page.getByTestId('diagnostics-sheet')).toContainText('configured (settings) · relay only');
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    // Pictures really flow through the relay.
    const t0 = (await videoState(page)).time;
    await page.waitForTimeout(1500);
    expect((await videoState(page)).time).toBeGreaterThan(t0);
  } finally {
    turn.stop();
  }
});

/**
 * Opt-in: pairs through the public relays that are built into the app, with no
 * local relay involved. It depends on third-party services and on what your
 * network lets through, so it does not run by default:
 *
 *   npm run test:public-relays
 */
test('pairing works through the built-in public relays', async () => {
  test.skip(!process.env.CAMLINK_PUBLIC_RELAYS, 'opt-in: set CAMLINK_PUBLIC_RELAYS=1 (npm run test:public-relays)');

  const monitorBrowser = await launch();
  const cameraBrowser = await launch();
  // No relay override: this is exactly what a freshly deployed site does.
  const page = await (await monitorBrowser.newContext({ viewport: { width: 1180, height: 820 } })).newPage();
  await page.goto(`${site.url}#/monitor`);
  await expect(page.getByTestId('pairing-url')).toHaveValue(/#\/camera\?p=/);
  await expect(page.getByTestId('relay-status')).toContainText(/[1-9]\/\d+ relays online/, { timeout: 30_000 });
  // Give the slower brokers a moment, then report each one.
  await page.waitForTimeout(6000);
  await page.getByRole('button', { name: 'Diagnostics' }).click();
  const sheet = await page.getByTestId('diagnostics-sheet').innerText();
  const relays = sheet.slice(sheet.indexOf('SIGNALING RELAYS'), sheet.indexOf('TURN')).split('\n').filter(Boolean).slice(1);
  console.log(`\n  Built-in relays as seen from this network:\n    ${relays.join(' ').replace(/(ONLINE|UNREACHABLE|CONNECTING|RETRYING)/g, '$1\n   ').trim()}\n`);
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  const url = await page.getByTestId('pairing-url').inputValue();
  const camera = await openCamera(cameraBrowser, url);
  await enableCamera(camera.page);
  await expectLive(page);

  // Leave nothing behind on the public brokers.
  await wake(page);
  await page.getByTestId('tool-disconnect').click();
  await expect(page.getByTestId('pairing-panel')).toBeVisible();
});
