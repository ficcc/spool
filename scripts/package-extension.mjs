// Builds the two extension packages from extension/ into release/:
//   spool-extension-<version>.zip        the GitHub download (unzip, then drag the folder onto the
//                                         extensions page); keeps the manifest `key`, so its ID matches
//                                         the one Spool for Windows trusts
//   spool-extension-<version>-store.zip   for the Chrome Web Store and Edge Add-ons: no `key` (the
//                                         store assigns the ID), and the store switch on (no YouTube)
//   spool-extension-<version>-store-with-key.zip   only with --key <file.pem>: the store package plus
//                                         key.pem, for the FIRST Chrome Web Store upload, so the store keeps
//                                         the same extension ID. Never put this one on GitHub.
// Run: node scripts/package-extension.mjs [--key "C:\path\to\spool-extension-key.pem"]
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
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

async function pack(name, { store, keyFile }) {
  const zip = new JSZip();
  if (keyFile) zip.file('key.pem', await readFile(keyFile));
  for (const file of await files(src)) {
    const path = relative(src, file).split(sep).join('/');
    // The store build leaves Instagram off (as it does YouTube), so it carries no Instagram page script.
    if (store && path === 'instagram-hook.js') continue;
    let data = await readFile(file);
    if (path === 'manifest.json') {
      const manifest = JSON.parse(data.toString('utf8'));
      if (store) delete manifest.key;
      if (store) manifest.content_scripts = manifest.content_scripts.filter((c) => !c.js.includes('instagram-hook.js'));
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

const keyArg = process.argv.indexOf('--key');
if (keyArg > 0) {
  const keyFile = resolve(process.argv[keyArg + 1] || '');
  // the private key must never sit inside the repository, where it could be committed
  if (!relative(root, keyFile).startsWith('..')) throw new Error('Keep the private key outside the repository folder.');
  await pack(`spool-extension-${version}-store-with-key.zip`, { store: true, keyFile });
  console.log('  (the with-key package is for your first Chrome Web Store upload only; never publish it)');
}
