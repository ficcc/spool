// Renders the store images from compose.html at the exact sizes the stores ask for.
// Needs Edge or Chrome (set BROWSER to its path if it isn't Edge's usual place) and puppeteer-core
// (npm i --no-save puppeteer-core). Run from the repository root: node store/images/render.mjs
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const { default: puppeteer } = await import('puppeteer-core');
const browser = await puppeteer.launch({
  executablePath: process.env.BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
});
const page = await browser.newPage();
await page.setViewport({ width: 1500, height: 900, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(join(here, 'compose.html')).href);
await new Promise((r) => setTimeout(r, 800));
const shots = [
  ['shot-1', 'screenshot-1-player-bar.png'],
  ['shot-2', 'screenshot-2-catches-downloads.png'],
  ['shot-3', 'screenshot-3-download-window.png'],
  ['tile', 'promo-small-440x280.png'],
  ['marquee', 'promo-marquee-1400x560.png'],
  ['og', '../../site/img/social-card.png'],
];
for (const [id, file] of shots) {
  const el = await page.$('#' + id);
  await el.screenshot({ path: join(here, file) });
  console.log(file);
}
await browser.close();
