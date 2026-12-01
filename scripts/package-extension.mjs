// Builds the two extension packages from extension/ into release/:
//   spool-extension-<version>.zip        the GitHub download (unzip, then drag the folder onto the
//                                         extensions page); keeps the manifest `key`, so its ID matches
//                                         the one Spool for Windows trusts
//   spool-extension-<version>-store.zip   for the Chrome Web Store and Edge Add-ons: no `key` (the
//                                         store assigns the ID), and the store switch on (no YouTube)
// Run: node scripts/package-extension.mjs
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const root = fileURLToPath(new URL('..', import.meta.url));
const src = join(root, 'extension');
const out = join(root, 'release');

async function files(dir) {
  const list = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) list.push(...(await files(full)));
    else list.push(full);
  }
  return list;
}

async function pack(name, { store }) {
  const zip = new JSZip();
  for (const file of await files(src)) {
    const path = relative(src, file).split(sep).join('/');
    let data = await readFile(file);
    if (path === 'manifest.json') {
      const manifest = JSON.parse(data.toString('utf8'));
      if (store) delete manifest.key;
      data = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    }
    if (path === 'config.js' && store) {
      data = Buffer.from(data.toString('utf8').replace('self.SPOOL_STORE_BUILD = false;', 'self.SPOOL_STORE_BUILD = true;'));
    }
    zip.file(path, data);
  }
  const body = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  await writeFile(join(out, name), body);
  console.log(`${name}  ${(body.length / 1048576).toFixed(1)} MB`);
}

const { version } = JSON.parse(await readFile(join(src, 'manifest.json'), 'utf8'));
await mkdir(out, { recursive: true });
await pack(`spool-extension-${version}.zip`, { store: false });
await pack(`spool-extension-${version}-store.zip`, { store: true });
