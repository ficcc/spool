import { mkdirSync, writeFileSync } from 'node:fs';
import { get } from 'node:https';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = resolve(root, 'src-tauri/resources/geoip/dbip-country-lite.mmdb');
const now = new Date();
const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
const url = `https://download.db-ip.com/free/dbip-country-lite-${month}.mmdb.gz`;

function fetchBytes(url, redirects = 5) {
  return new Promise((resolvePromise, reject) => {
    const req = get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        resolvePromise(fetchBytes(new URL(res.headers.location, url).toString(), redirects - 1));
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        res.resume();
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolvePromise(Buffer.concat(chunks)));
    });
    req.setTimeout(60000, () => req.destroy(new Error(`timed out fetching ${url}`)));
    req.on('error', reject);
  });
}

const gz = await fetchBytes(url);
const db = gunzipSync(gz);
if (db.length < 1024 || !db.includes(Buffer.from('\xab\xcd\xefMaxMind.com', 'binary'))) {
  throw new Error(`The downloaded file from ${url} is not an MMDB database`);
}
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, db);
console.log(`wrote ${target} (${db.length} bytes) from ${url}`);
