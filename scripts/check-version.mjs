// Checks that the app, the extension and the tag all carry the same version before a release.
// Run: node scripts/check-version.mjs v1.0.0   (or with no tag to just print the versions)
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = async (p) => readFile(root + p, 'utf8');
const versions = {
  'src-tauri/tauri.conf.json': JSON.parse(await read('src-tauri/tauri.conf.json')).version,
  'src-tauri/Cargo.toml': (await read('src-tauri/Cargo.toml')).match(/^version\s*=\s*"([^"]+)"/m)[1],
  'package.json': JSON.parse(await read('package.json')).version,
  'extension/manifest.json': JSON.parse(await read('extension/manifest.json')).version,
};
const tag = process.argv[2]?.replace(/^refs\/tags\//, '').replace(/^v/, '');
const wanted = tag || versions['src-tauri/tauri.conf.json'];
// A tag with a suffix (v1.0.1-test) builds that version as a separate test draft, so it never
// lands on the real v1.0.1 release.
const matches = (v) => v === wanted || wanted.startsWith(`${v}-`);
let ok = true;
for (const [file, v] of Object.entries(versions)) {
  const match = matches(v);
  ok &&= match;
  console.log(`${match ? 'ok  ' : 'DIFF'}  ${v.padEnd(10)} ${file}`);
}
if (!ok) {
  console.error(`\nEvery file must say ${wanted}${tag ? ` to match the tag v${tag}` : ''}.`);
  process.exit(1);
}
