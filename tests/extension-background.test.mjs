// The extension's background script, run with a stand-in browser: which downloads Spool takes,
// and when the browser's own download popup is hidden.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const dir = new URL('../extension/', import.meta.url);
const read = (name) => readFileSync(new URL(name, dir), 'utf8');

function event() {
  const listeners = [];
  return { addListener: (f) => listeners.push(f), fire: (...args) => listeners.map((f) => f(...args)) };
}

/** Starts the background script. `session` is what an earlier run of it left behind. */
function start({ session = {}, enableFails = false } = {}) {
  const b = { popup: 'visible', popupCalls: [], downloads: new Map(), sent: [], flashes: [], session, ports: 0 };
  const act = (name, from, to) => (id) => {
    const d = b.downloads.get(id);
    if (!d || !from.includes(d.is)) return Promise.reject(new Error('Download must be in progress'));
    d.is = to;
    d.log.push(name);
    return Promise.resolve();
  };
  const area = (store) => ({
    get: async (keys) => Object.fromEntries([].concat(keys ?? Object.keys(store)).filter((k) => k in store).map((k) => [k, structuredClone(store[k])])),
    set: async (o) => void Object.assign(store, structuredClone(o)),
    remove: async (keys) => [].concat(keys).forEach((k) => delete store[k]),
  });
  b.created = event();
  b.message = event();
  b.naming = event();
  const noop = () => new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : noop()), apply: () => Promise.resolve(undefined) });
  const chrome = {
    runtime: {
      id: 'spool', getManifest: () => ({ version: '1' }), onMessage: b.message, onInstalled: event(), onStartup: event(),
      connectNative: () => {
        b.ports++;
        b.fromApp = event();
        b.hostGone = event();
        return { onMessage: b.fromApp, onDisconnect: b.hostGone, postMessage: (m) => b.sent.push(m) };
      },
    },
    downloads: {
      onCreated: b.created, onChanged: event(), onDeterminingFilename: b.naming,
      pause: act('pause', ['running'], 'paused'),
      resume: act('resume', ['paused'], 'running'),
      cancel: act('cancel', ['paused', 'running'], 'cancelled'),
      erase: async () => [],
      search: async ({ id }) => [...b.downloads].filter(([i]) => id == null || i === id).map(([i, d]) => ({ id: i, state: d.is === 'complete' ? 'complete' : 'in_progress', paused: d.is === 'paused' })),
      setUiOptions: async ({ enabled }) => {
        b.popupCalls.push(enabled);
        if (enabled && enableFails) throw new Error('Another extension has disabled the download UI');
        b.popup = enabled ? 'visible' : 'hidden';
      },
    },
    tabs: {
      onActivated: event(), onCreated: event(), onRemoved: event(), onUpdated: event(), onReplaced: event(),
      query: async () => [{ id: 7, url: 'https://site.test/page' }], get: async () => ({ id: 7 }),
      sendMessage: async (_id, m) => { if (m.type !== 'PAGE_ART') b.flashes.push(m.type); },
    },
    storage: { local: area({}), session: area(session), onChanged: event() },
    cookies: { getAll: async () => [] },
    management: { getSelf: async () => ({ installType: 'normal' }) },
  };
  const sandbox = {
    chrome: new Proxy(chrome, { get: (t, k) => t[k] ?? noop() }),
    navigator: { userAgent: 'test' }, URL, setTimeout, clearTimeout, setInterval, clearInterval, structuredClone, Date, console, TextDecoder, TextEncoder, AbortController,
    fetch: () => Promise.reject(new Error('no network')),
  };
  sandbox.self = sandbox;
  sandbox.importScripts = (...names) => names.forEach((n) => vm.runInContext(read(n), sandbox));
  vm.createContext(sandbox);
  vm.runInContext(read('background.js'), sandbox);

  b.wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  b.app = async (m) => { b.fromApp.fire(m); await b.wait(); };
  b.settings = (catchDownloads = true, skipSites = []) => b.app({ type: 'settings', catchDownloads, skipSites });
  b.spoolRuns = async (jobs = []) => { await b.app({ type: 'pong' }); await b.settings(); await b.app({ type: 'jobs', jobs }); };
  b.download = async (id, { is = 'running', url = `https://files.test/${id}.bin` } = {}) => {
    b.downloads.set(id, { is, log: [] });
    b.created.fire({ id, url, finalUrl: url, state: 'in_progress', filename: '', totalBytes: 100, referrer: '' });
    await b.wait();
    return b.downloads.get(id);
  };
  /** The browser is about to name the file (and to ask where to save it, if it is set to). */
  b.name = async (id) => {
    const n = { asked: false };
    const held = b.naming.fire({ id, filename: `${id}.bin` }, () => { n.asked = true; }).includes(true);
    if (!held) n.asked = true;
    await b.wait();
    return n;
  };
  b.requests = () => b.sent.filter((m) => m.type === 'download');
  b.accept = async (jobId) => { await b.wait(500); await b.app({ type: 'started', requestId: b.requests().at(-1).requestId, ok: true, jobId, pending: true }); };
  return b;
}

const waiting = (id) => ({ id, status: 'pending', downloaded: 0 });
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test('the browser popup is hidden while Spool runs and shown again when it quits', async () => {
  const b = start();
  await b.wait();
  expect(b.popup).toBe('visible');
  await b.spoolRuns();
  expect(b.popup).toBe('hidden');
  await b.app({ type: 'offline' });
  expect(b.popup).toBe('visible');
});

test('the browser popup is shown when the connection to Spool breaks', async () => {
  const b = start();
  await b.spoolRuns();
  b.hostGone.fire();
  await b.wait();
  expect(b.popup).toBe('visible');
});

test('the browser popup follows the "Catch downloads" setting', async () => {
  const b = start();
  await b.spoolRuns();
  await b.settings(false);
  expect(b.popup).toBe('visible');
  const d = await b.download(1);
  expect(d.log).toEqual([]);
  await b.settings(true);
  expect(b.popup).toBe('hidden');
});

test('a popup left hidden by an earlier run is shown again when Spool is closed', async () => {
  const b = start();
  await b.wait();
  expect(b.popupCalls).toEqual([true]);
});

test('hiding still works after showing the popup failed', async () => {
  const b = start({ enableFails: true });
  await b.spoolRuns();
  expect(b.popup).toBe('hidden');
});

test('a closed Spool gets nothing and the browser keeps its download', async () => {
  const b = start();
  await b.app({ type: 'offline' });
  const d = await b.download(1);
  await b.wait(5000);
  expect(d.log).toEqual([]);
  expect(b.requests()).toEqual([]);
});

test('a download that woke the extension is still caught once Spool answers', async () => {
  const b = start();
  const d = await b.download(1);
  expect(d.is).toBe('running');
  await b.spoolRuns();
  await b.wait(600);
  expect(d.is).toBe('paused');
  expect(b.requests()).toHaveLength(1);
});

test('the browser copy resumes at once when Spool quits with its window open', async () => {
  const b = start();
  await b.spoolRuns();
  const d = await b.download(1);
  await b.accept('j1');
  await b.app({ type: 'jobs', jobs: [waiting('j1')] });
  expect(d.is).toBe('paused');
  await b.app({ type: 'offline' });
  expect(d.is).toBe('running');
});

test('the browser copy resumes at once when Spool quits before answering', async () => {
  const b = start();
  await b.spoolRuns();
  const d = await b.download(1);
  await b.wait(500);
  expect(d.is).toBe('paused');
  await b.app({ type: 'offline' });
  expect(d.is).toBe('running');
});

test('a download the person asked for keeps waiting while Spool starts', async () => {
  const b = start();
  await b.wait();
  b.message.fire({ type: 'START_DOWNLOAD', stream: { url: 'https://files.test/a.mp4', format: 'MP4' } }, {}, () => {});
  await b.wait(600);
  expect(b.requests()).toHaveLength(1);
  const before = b.requests().length;
  await b.app({ type: 'offline' });
  await b.wait(1000);
  expect(b.requests()).toHaveLength(before);
  expect(b.popupCalls).not.toContain(false);
});

test('closing Spool\'s window without starting cancels the browser copy', async () => {
  const b = start();
  await b.spoolRuns();
  const d = await b.download(1);
  await b.accept('j1');
  await b.app({ type: 'jobs', jobs: [waiting('j1')] });
  await b.app({ type: 'jobs', jobs: [] });
  await b.wait(1500);
  expect(d.is).toBe('cancelled');
});

test('quitting Spool with its window open is not taken for closing the window', async () => {
  const b = start();
  await b.spoolRuns();
  const d = await b.download(1);
  await b.accept('j1');
  await b.app({ type: 'jobs', jobs: [waiting('j1')] });
  await b.app({ type: 'jobs', jobs: [] }); // the quitting app closes its windows first
  await b.wait(200);
  await b.app({ type: 'offline' });
  await b.wait(3000);
  expect(d.is).toBe('running');
});

test('a window closed very quickly still cancels the browser copy', async () => {
  const b = start();
  await b.spoolRuns();
  const d = await b.download(1);
  await b.wait(500);
  await b.app({ type: 'jobs', jobs: [waiting('j1')] }); // the list arrives before the answer
  await b.accept('j1');
  await b.app({ type: 'jobs', jobs: [] });
  await b.wait(1500);
  expect(d.is).toBe('cancelled');
});

test('a list from just before the hand-over does not give the file back', async () => {
  const b = start();
  await b.spoolRuns();
  const d = await b.download(1);
  await b.accept('j1');
  await b.app({ type: 'jobs', jobs: [] });
  await b.app({ type: 'jobs', jobs: [waiting('j1')] });
  await b.wait(3000);
  expect(d.is).toBe('paused');
  expect(b.flashes).toEqual(['CAUGHT']);
});

test('closing the window is noticed while other downloads keep the list busy', async () => {
  const b = start();
  await b.spoolRuns();
  const d = await b.download(1);
  await b.accept('j1');
  await b.app({ type: 'jobs', jobs: [waiting('j1')] });
  for (let i = 0; i < 5; i++) {
    await b.app({ type: 'jobs', jobs: [{ id: 'other', status: 'downloading', downloaded: i }] });
    await b.wait(400);
  }
  expect(d.is).toBe('cancelled');
});

test('a second download is not judged by the list from before it', async () => {
  const b = start();
  await b.spoolRuns();
  const first = await b.download(1);
  await b.accept('j1');
  await b.app({ type: 'jobs', jobs: [waiting('j1')] });
  const second = await b.download(2);
  await b.app({ type: 'jobs', jobs: [] }); // the first window is closed
  await b.accept('j2');
  await b.wait(700);
  expect([first.is, second.is]).toEqual(['cancelled', 'paused']);
  await b.app({ type: 'jobs', jobs: [waiting('j2')] });
  await b.wait(3000);
  expect(second.is).toBe('paused');
});

test('a hand-over Spool never lists goes back to the browser', async () => {
  const b = start();
  await b.spoolRuns();
  const d = await b.download(1);
  await b.accept('j1');
  await b.app({ type: 'jobs', jobs: [] });
  await b.wait(1500);
  expect(d.is).toBe('running');
  expect(b.flashes).toEqual(['CAUGHT', 'HANDBACK']);
});

test('the same file caught twice leaves no browser copy stuck', async () => {
  const b = start();
  await b.spoolRuns();
  const first = await b.download(1, { url: 'https://files.test/same.bin' });
  await b.accept('j1');
  const second = await b.download(2, { url: 'https://files.test/same.bin' });
  await b.accept('j1');
  await b.app({ type: 'jobs', jobs: [{ id: 'j1', status: 'downloading', downloaded: 5 }] });
  expect([first.is, second.is]).toEqual(['cancelled', 'cancelled']);
});

test('a tiny file the browser already finished is mentioned on the page', async () => {
  const b = start();
  await b.spoolRuns();
  await b.download(1, { is: 'complete' });
  expect(b.flashes).toEqual(['BROWSER_SAVED']);
  expect(b.requests()).toEqual([]);
});

test('a download Spool refuses goes back to the browser and says so', async () => {
  const b = start();
  await b.spoolRuns();
  const d = await b.download(1);
  await b.wait(500);
  await b.app({ type: 'started', requestId: b.requests()[0].requestId, ok: false, error: 'no' });
  expect(d.is).toBe('running');
  expect(b.flashes).toEqual(['HANDBACK']);
});

test('after the extension restarts, a waiting copy is finished with Spool or given back', async () => {
  const session = {};
  const b = start({ session });
  await b.spoolRuns();
  await b.download(1);
  await b.accept('j1');

  const again = start({ session: structuredClone(session) });
  again.downloads.set(1, { is: 'paused', log: [] });
  await again.app({ type: 'offline' }); // older versions of Spool say this first, even when running
  await again.spoolRuns([{ id: 'j1', status: 'downloading', downloaded: 5 }]);
  expect(again.downloads.get(1).is).toBe('cancelled');

  const closed = start({ session: structuredClone(session) });
  closed.downloads.set(1, { is: 'paused', log: [] });
  await closed.app({ type: 'offline' });
  await closed.wait(5000);
  expect(closed.downloads.get(1).is).toBe('running');
});

test('a stray % in the address does not leave the browser copy stuck', async () => {
  const b = start();
  await b.spoolRuns();
  await b.download(1, { url: 'https://files.test/100%.zip' });
  await b.wait(500);
  expect(b.requests()[0]?.request.fileName).toBe('100%.zip');
});

test('a skipped site stays with the browser', async () => {
  const b = start();
  await b.spoolRuns();
  await b.settings(true, ['files.test']);
  const d = await b.download(1);
  await b.wait(500);
  expect(d.log).toEqual([]);
  expect(b.requests()).toEqual([]);
});

test('the browser does not ask where to save a file while Spool is taking it', async () => {
  const b = start();
  await b.spoolRuns();
  await b.download(1);
  const n = await b.name(1);
  await b.accept('j1');
  await b.app({ type: 'jobs', jobs: [{ id: 'j1', status: 'downloading', downloaded: 5 }] });
  await b.wait(3000);
  expect(n.asked).toBe(false);
});

test('the browser asks where to save a file it gets back', async () => {
  const b = start();
  await b.spoolRuns();
  await b.download(1);
  const n = await b.name(1);
  await b.accept('j1');
  expect(n.asked).toBe(false);
  await b.app({ type: 'offline' });
  expect(n.asked).toBe(true);
});

test('the browser asks as usual about files Spool leaves alone', async () => {
  const b = start();
  await b.app({ type: 'offline' });
  await b.wait(2000);
  await b.download(1);
  expect((await b.name(1)).asked).toBe(true);
  await b.spoolRuns();
  await b.settings(true, ['files.test']);
  await b.download(2);
  expect((await b.name(2)).asked).toBe(true);
  await b.settings(true, []);
  await b.download(3, { is: 'complete' });
  expect((await b.name(3)).asked).toBe(true);
});
