#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Generates docs/social-preview.png (1280x640, the GitHub social preview) and icon.png
 * (the 512x512 MCPB bundle icon), in the same look as asifrana.com's share images. No vendor logo.
 *
 *   npm run social
 *
 * Needs Google Chrome (or CHROME_PATH). Fonts come from FONT_DIR (default: the site's
 * public/fonts); without them it falls back to the system sans-serif.
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fontDir = process.env.FONT_DIR;
if (!fontDir) throw new Error('Set FONT_DIR to a folder with the site fonts (e.g. asifrana.com/public/fonts).');
const executablePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const font = (f) => {
  const p = path.join(fontDir, f);
  return existsSync(p) ? `url('data:font/woff2;base64,${readFileSync(p).toString('base64')}')` : 'local("Helvetica Neue")';
};
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const card = {
  eyebrow: 'Open-source MCP server',
  title: 'Deputy MCP Server',
  pills: ["Who's working now", 'Labour cost by location', 'Fill open shifts'],
};

const css = `
@font-face { font-family: B; src: ${font('schibsted-grotesk-latin-wght.woff2')}; font-weight: 400 900; }
@font-face { font-family: G; src: ${font('geist-latin-wght.woff2')}; font-weight: 100 900; }
* { box-sizing: border-box; margin: 0; }
body { width: 1280px; height: 640px; background: #FAFAF7; color: #0E1013; font-family: G, sans-serif; position: relative; overflow: hidden; }
.dots { position: absolute; inset: 0; background-image: radial-gradient(circle at 1px 1px, rgba(14,16,19,.10) 1px, transparent 0); background-size: 26px 26px;
  -webkit-mask-image: radial-gradient(70% 90% at 90% 10%, #000 10%, transparent 70%); }
.glow { position: absolute; right: -140px; bottom: -180px; width: 560px; height: 560px; border-radius: 50%; background: radial-gradient(circle, rgba(255,74,18,.30), transparent 65%); }
.wrap { position: absolute; inset: 64px 72px; display: flex; flex-direction: column; }
.logo { display: flex; align-items: center; gap: 12px; font-family: B; font-weight: 800; font-size: 32px; letter-spacing: -.035em; }
.logo i { width: 16px; height: 16px; background: #FF4A12; border-radius: 3px; display: block; }
.eyebrow { margin-top: auto; font-size: 24px; font-weight: 600; color: #5D6169; }
h1 { margin-top: 16px; font-family: B; font-weight: 800; font-size: 76px; line-height: 1.02; letter-spacing: -.035em; max-width: 1040px; }
.meta { margin-top: 34px; display: flex; gap: 14px; }
.pill { padding: 12px 22px; border-radius: 999px; background: #0E1013; color: #FAFAF7; font-size: 24px; font-weight: 600; }
.pill.light { background: #EDEDE6; color: #0E1013; }
`;
const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>
<div class="dots"></div><div class="glow"></div>
<div class="wrap"><div class="logo"><i></i>asif rana</div>
<p class="eyebrow">${esc(card.eyebrow)}</p><h1>${esc(card.title)}</h1>
<div class="meta">${card.pills.map((p, i) => `<span class="pill${i ? ' light' : ''}">${esc(p)}</span>`).join('')}</div></div></body></html>`;

const icon = (size) => `<!doctype html><html><head><style>*{margin:0}body{width:${size}px;height:${size}px;background:#0E1013;display:grid;place-items:center}
i{display:block;width:${Math.round(size * 0.44)}px;height:${Math.round(size * 0.44)}px;background:#FF4A12;border-radius:${Math.round(size * 0.08)}px}</style></head><body><i></i></body></html>`;

mkdirSync(path.join(root, 'docs'), { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
await page.setContent(html, { waitUntil: 'load' });
await page.evaluate(() => globalThis.document.fonts.ready); // runs in the browser
await page.screenshot({ path: path.join(root, 'docs', 'social-preview.png') });
console.log('docs/social-preview.png');
await page.setViewportSize({ width: 512, height: 512 });
await page.setContent(icon(512));
await page.screenshot({ path: path.join(root, 'icon.png') });
console.log('icon.png');
await browser.close();
