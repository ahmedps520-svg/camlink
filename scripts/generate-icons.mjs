#!/usr/bin/env node
/**
 * Renders the app icons from one SVG definition.
 *
 *   npm run icons
 *
 * Outputs (committed, so a normal build does not need this script):
 *   public/favicon.svg                 rounded, for browser tabs
 *   public/apple-touch-icon.png        180 px, full bleed (iOS rounds the corners itself)
 *   public/icons/icon-192.png          full bleed
 *   public/icons/icon-512.png          full bleed
 *   public/icons/maskable-512.png      mark kept inside the 80 % safe zone
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = fileURLToPath(new URL('..', import.meta.url));

/** A lens ring with a red tally light: the two things every camera monitor has. */
function mark(scale = 1) {
  const s = (n) => (256 + (n - 256) * scale).toFixed(2);
  const r = (n) => (n * scale).toFixed(2);
  return `
    <circle cx="${s(256)}" cy="${s(256)}" r="${r(128)}" fill="none" stroke="#ededf0" stroke-width="${r(15)}"/>
    <circle cx="${s(256)}" cy="${s(256)}" r="${r(58)}" fill="none" stroke="#6c6c75" stroke-width="${r(11)}"/>
    <circle cx="${s(256)}" cy="${s(256)}" r="${r(15)}" fill="#ededf0"/>
    <circle cx="${s(398)}" cy="${s(114)}" r="${r(24)}" fill="#ff3b30"/>`;
}

function svg({ rounded = false, scale = 1 } = {}) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" ${rounded ? 'rx="112"' : ''} fill="#0a0a0c"/>${mark(scale)}
</svg>`;
}

async function png(source, size, file) {
  await sharp(Buffer.from(source), { density: 384 }).resize(size, size).png({ compressionLevel: 9 }).toFile(`${root}public/${file}`);
  console.log(`wrote public/${file}`);
}

await mkdir(`${root}public/icons`, { recursive: true });
await writeFile(`${root}public/favicon.svg`, svg({ rounded: true }));
console.log('wrote public/favicon.svg');
await png(svg(), 180, 'apple-touch-icon.png');
await png(svg(), 192, 'icons/icon-192.png');
await png(svg(), 512, 'icons/icon-512.png');
await png(svg({ scale: 0.72 }), 512, 'icons/maskable-512.png');
