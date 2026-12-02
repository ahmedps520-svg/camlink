import { spawn, type ChildProcess } from 'node:child_process';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.map': 'application/json',
};

export interface StaticSite {
  /** e.g. http://127.0.0.1:41234/camlink/ */
  url: string;
  close(): Promise<void>;
}

/**
 * Serves the production build under a sub-path, exactly like GitHub Pages
 * serves a project site at https://user.github.io/<repo>/. Anything outside the
 * sub-path is a 404, so an absolute asset URL in the build would fail the tests.
 */
export async function serveBuild(basePath = '/camlink/'): Promise<StaticSite> {
  const dist = join(ROOT, 'dist');
  if (!existsSync(join(dist, 'index.html'))) throw new Error('dist/ is missing. Run "npm run build" first.');
  const server: Server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? '/').split('?')[0]!);
    if (path === basePath.slice(0, -1)) {
      res.writeHead(301, { location: basePath });
      res.end();
      return;
    }
    if (!path.startsWith(basePath)) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found (outside the site sub-path)');
      return;
    }
    let relative = normalize(path.slice(basePath.length));
    if (relative === '' || relative === '.' || relative.endsWith('/')) relative = join(relative, 'index.html');
    const file = join(dist, relative);
    if (!file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    createReadStream(file).pipe(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}${basePath}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export interface Relay {
  /** e.g. ws://127.0.0.1:41235 */
  url: string;
  stop(): void;
  /** Kills the relay and starts it again on the same port, as a signaling outage would look. */
  restart(): Promise<void>;
}

/** Runs the real Node relay from server/relay-node. */
export async function startRelay(): Promise<Relay> {
  const port = 21000 + Math.floor(Math.random() * 20000);
  const script = join(ROOT, 'server/relay-node/server.mjs');
  let proc: ChildProcess | null = null;
  const launch = () =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, [script], {
        env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      proc = child;
      child.stdout!.on('data', (chunk: Buffer) => {
        if (chunk.toString().includes('listening')) resolve();
      });
      child.on('exit', (code) => reject(new Error(`relay exited (${code})`)));
    });
  await launch();
  return {
    url: `ws://127.0.0.1:${port}`,
    stop: () => {
      proc?.kill();
      proc = null;
    },
    restart: async () => {
      const old = proc;
      if (old) {
        await new Promise<void>((resolve) => {
          old.removeAllListeners('exit');
          old.once('exit', () => resolve());
          old.kill();
        });
      }
      await launch();
    },
  };
}
