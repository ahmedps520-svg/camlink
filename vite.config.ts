import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { VitePWA } from 'vite-plugin-pwa';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

/**
 * `base: './'` makes every asset URL relative, so the same build works at
 * https://user.github.io/camlink/, on a custom domain root, or from any other
 * sub-path without rebuilding. Routing is hash based, so GitHub Pages never
 * has to rewrite a URL.
 */
export default defineConfig(({ mode }) => ({
  base: process.env.CAMLINK_BASE ?? './',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_ID__: JSON.stringify(new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')),
  },
  plugins: [
    react(),
    tailwindcss(),
    // `npm run dev:https` serves a self-signed certificate so the camera can be
    // tested from a phone on the LAN (getUserMedia needs a secure context).
    ...(mode === 'https' ? [basicSsl()] : []),
    VitePWA({
      // Never reload the page behind the user's back: a silent reload would cut
      // a live stream. The app offers the update on the home screen instead.
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'apple-touch-icon.png', 'icons/*.png'],
      manifest: {
        id: './',
        name: 'CAMLINK',
        short_name: 'CAMLINK',
        description:
          'Turn an iPhone into a live camera and an iPad into a wireless monitor. Peer-to-peer, low latency.',
        lang: 'en',
        dir: 'ltr',
        start_url: './',
        scope: './',
        display: 'standalone',
        display_override: ['standalone', 'fullscreen'],
        orientation: 'any',
        background_color: '#000000',
        theme_color: '#000000',
        categories: ['photo', 'video', 'utilities'],
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          {
            src: 'icons/maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
        shortcuts: [
          { name: 'Monitor', url: './#/monitor', description: 'Use this device as the monitor' },
          { name: 'Camera', url: './#/camera', description: 'Use this device as the camera' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest}'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
        clientsClaim: false,
        skipWaiting: false,
      },
      devOptions: { enabled: false },
    }),
  ],
  build: {
    target: ['safari16.4', 'chrome111', 'firefox115'],
    sourcemap: true,
    chunkSizeWarningLimit: 700,
  },
  server: { host: true, port: 5173, strictPort: false },
  preview: { host: true, port: 4173, strictPort: false },
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
    testTimeout: 20_000,
  },
}));
