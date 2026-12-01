// Runs one ffmpeg command on files handed over as Blobs (read lazily, not copied into memory)
// and sends back the finished file. One worker per command; the offscreen page terminates it.
self.onmessage = async (event) => {
  const { inputs, args, outName, coreURL, wasmURL } = event.data;
  const logs = [];
  try {
    importScripts(coreURL);
    const core = await self.createFFmpegCore({
      mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL, workerURL: '' }))}`,
    });
    core.setLogger(({ message }) => {
      logs.push(message);
      if (logs.length > 30) logs.shift();
    });
    core.setProgress(({ progress }) => {
      if (Number.isFinite(progress)) self.postMessage({ type: 'progress', progress: Math.max(0, Math.min(1, progress)) });
    });
    core.FS.mkdir('/in');
    core.FS.mount(
      core.FS.filesystems.WORKERFS,
      { blobs: inputs.map((i) => ({ name: i.name, data: i.blob })) },
      '/in'
    );
    const ret = core.exec(...args);
    if (ret !== 0) throw new Error(`ffmpeg exited with ${ret}: ${logs.slice(-5).join(' | ')}`);
    const data = core.FS.readFile(outName);
    if (!data || !data.byteLength) throw new Error('ffmpeg produced an empty file');
    self.postMessage({ type: 'done', data }, [data.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', error: err && err.message ? err.message : String(err), logs: logs.slice(-8) });
  }
};
