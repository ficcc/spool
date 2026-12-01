import { createSegments } from '../data/initialData';
import type { DownloadItem, SegmentState } from '../types';

export interface EngineCallbacks {
  onUpdate: (id: string, updater: (prev: DownloadItem) => DownloadItem) => void;
  onComplete: (item: DownloadItem) => void;
  onError: (item: DownloadItem, message: string) => void;
}

class MultiSegmentDownloadEngine {
  private controllers = new Map<string, AbortController>();
  private simTimers = new Map<string, number>();

  start(item: DownloadItem, callbacks: EngineCallbacks): void {
    this.stop(item.id);
    if (item.isSimulation) {
      this.startSimulated(item, callbacks);
    } else {
      void this.startReal(item, callbacks);
    }
  }

  stop(id: string): void {
    const ctrl = this.controllers.get(id);
    if (ctrl) {
      ctrl.abort();
      this.controllers.delete(id);
    }
    const timer = this.simTimers.get(id);
    if (timer != null) {
      window.clearInterval(timer);
      this.simTimers.delete(id);
    }
  }

  stopAll(): void {
    for (const id of [...this.controllers.keys(), ...this.simTimers.keys()]) {
      this.stop(id);
    }
  }

  private async startReal(item: DownloadItem, callbacks: EngineCallbacks): Promise<void> {
    const controller = new AbortController();
    this.controllers.set(item.id, controller);

    callbacks.onUpdate(item.id, (prev) => ({
      ...prev,
      status: 'connecting',
      errorMessage: undefined,
      lastTryDate: new Date().toLocaleString(),
    }));

    try {
      const head = await fetch(item.url, { method: 'HEAD', signal: controller.signal });
      const total = Number(head.headers.get('content-length') || item.sizeBytes || 0);
      const acceptRanges = (head.headers.get('accept-ranges') || '').toLowerCase().includes('bytes');
      const contentType = (head.headers.get('content-type') || '').toLowerCase();

      // Real HLS .m3u8 media playlist download
      if (item.url.toLowerCase().includes('.m3u8') || contentType.includes('mpegurl')) {
        await this.downloadHlsPlaylist(item, controller, callbacks);
        return;
      }

      if (acceptRanges && total > 128 * 1024) {
        const count = Math.max(1, Math.min(16, item.maxConnections || 8));
        const segments = createSegments(total, count, 0);
        const buffers: Uint8Array[] = new Array(count);

        callbacks.onUpdate(item.id, (prev) => ({
          ...prev,
          sizeBytes: total,
          downloadedBytes: 0,
          resumeCapable: true,
          status: 'downloading',
          segments,
        }));

        const startTime = performance.now();

        await Promise.all(
          segments.map(async (seg, idx) => {
            const res = await fetch(item.url, {
              headers: { Range: `bytes=${seg.startByte}-${seg.endByte}` },
              signal: controller.signal,
            });
            if (!res.ok && res.status !== 206) {
              throw new Error(`HTTP ${res.status}`);
            }
            const reader = res.body?.getReader();
            const chunks: Uint8Array[] = [];
            let segDownloaded = 0;

            if (reader) {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                chunks.push(value);
                segDownloaded += value.byteLength;
                const elapsed = Math.max(0.1, (performance.now() - startTime) / 1000);

                callbacks.onUpdate(item.id, (prev) => {
                  const nextSegs = prev.segments.map((s, sIdx) =>
                    sIdx === idx
                      ? {
                          ...s,
                          downloadedBytes: segDownloaded,
                          status: 'receiving' as const,
                          speedBps: segDownloaded / elapsed,
                        }
                      : s
                  );
                  const totalDl = nextSegs.reduce((acc, s) => acc + s.downloadedBytes, 0);
                  const rate = totalDl / elapsed;
                  const remain = rate > 0 ? Math.max(0, (total - totalDl) / rate) : null;
                  return {
                    ...prev,
                    downloadedBytes: totalDl,
                    transferRateBps: rate,
                    timeLeftSec: remain,
                    segments: nextSegs,
                  };
                });
              }
              const merged = new Uint8Array(chunks.reduce((acc, c) => acc + c.byteLength, 0));
              let offset = 0;
              for (const c of chunks) {
                merged.set(c, offset);
                offset += c.byteLength;
              }
              buffers[idx] = merged;
            } else {
              const buf = new Uint8Array(await res.arrayBuffer());
              buffers[idx] = buf;
              segDownloaded = buf.byteLength;
            }

            callbacks.onUpdate(item.id, (prev) => ({
              ...prev,
              segments: prev.segments.map((s, sIdx) =>
                sIdx === idx
                  ? { ...s, downloadedBytes: segDownloaded, status: 'completed', speedBps: 0 }
                  : s
              ),
            }));
          })
        );

        const blob = new Blob(buffers.map((b) => b.buffer as ArrayBuffer));
        const blobUrl = URL.createObjectURL(blob);
        let completedItem: DownloadItem | null = null;
        callbacks.onUpdate(item.id, (prev) => {
          completedItem = {
            ...prev,
            status: 'complete',
            downloadedBytes: total,
            transferRateBps: 0,
            timeLeftSec: 0,
            blobUrl,
          };
          return completedItem;
        });
        this.controllers.delete(item.id);
        if (completedItem) callbacks.onComplete(completedItem);
        return;
      }

      // Single-stream fallback when Range isn't advertised
      const res = await fetch(item.url, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const estTotal = Number(res.headers.get('content-length') || total || 0);
      const reader = res.body?.getReader();
      const chunks: Uint8Array[] = [];
      let downloaded = 0;
      const startTime = performance.now();

      callbacks.onUpdate(item.id, (prev) => ({
        ...prev,
        sizeBytes: estTotal,
        resumeCapable: false,
        status: 'downloading',
        segments: createSegments(estTotal || 1, 1, 0),
      }));

      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          downloaded += value.byteLength;
          const elapsed = Math.max(0.1, (performance.now() - startTime) / 1000);
          const rate = downloaded / elapsed;
          callbacks.onUpdate(item.id, (prev) => ({
            ...prev,
            downloadedBytes: downloaded,
            sizeBytes: Math.max(prev.sizeBytes, downloaded),
            transferRateBps: rate,
            timeLeftSec: estTotal > downloaded && rate > 0 ? (estTotal - downloaded) / rate : null,
            segments: [
              {
                index: 1,
                startByte: 0,
                endByte: Math.max(downloaded - 1, 0),
                downloadedBytes: downloaded,
                status: 'receiving',
                speedBps: rate,
              },
            ],
          }));
        }
      }

      const blob = new Blob(chunks.map((c) => c.buffer as ArrayBuffer));
      const blobUrl = URL.createObjectURL(blob);
      let completedItem: DownloadItem | null = null;
      callbacks.onUpdate(item.id, (prev) => {
        completedItem = {
          ...prev,
          status: 'complete',
          sizeBytes: downloaded || prev.sizeBytes,
          downloadedBytes: downloaded,
          transferRateBps: 0,
          timeLeftSec: 0,
          blobUrl,
          segments: [
            {
              index: 1,
              startByte: 0,
              endByte: Math.max(downloaded - 1, 0),
              downloadedBytes: downloaded,
              status: 'completed',
              speedBps: 0,
            },
          ],
        };
        return completedItem;
      });
      this.controllers.delete(item.id);
      if (completedItem) callbacks.onComplete(completedItem);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      this.controllers.delete(item.id);

      // If the StreamPulse MV3 Browser Extension is installed on this page, hand off directly to it
      const extReady = (window as unknown as { __streamPulseExtConnected?: boolean })
        .__streamPulseExtConnected;
      if (extReady) {
        window.postMessage(
          {
            source: 'STREAMPULSE_APP',
            type: 'START_DOWNLOAD',
            stream: { url: item.url, filename: item.fileName, format: item.format || 'MP4' },
          },
          '*'
        );
        callbacks.onUpdate(item.id, (prev) => ({
          ...prev,
          status: 'complete',
          transferRateBps: 0,
          timeLeftSec: 0,
          description: 'Transferred to StreamPulse Browser Extension',
        }));
        callbacks.onComplete(item);
        return;
      }

      // Otherwise trigger native browser download fallback and explain extension benefit
      try {
        const a = document.createElement('a');
        a.href = item.url;
        a.download = item.fileName;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        a.remove();
      } catch {
        // Ignore popup blockers
      }

      const message =
        'CORS restricted in web tab — opened native browser download. Load the StreamPulse Extension (.zip) for multi-segment capture.';
      callbacks.onUpdate(item.id, (prev) => ({
        ...prev,
        status: 'error',
        transferRateBps: 0,
        errorMessage: message,
      }));
      callbacks.onError(item, message);
    }
  }

  private async downloadHlsPlaylist(
    item: DownloadItem,
    controller: AbortController,
    callbacks: EngineCallbacks
  ): Promise<void> {
    const res = await fetch(item.url, { signal: controller.signal });
    const text = await res.text();
    const segUrls = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => new URL(l, item.url).href);

    if (segUrls.length === 0) {
      throw new Error('No media segments found in HLS playlist.');
    }

    const totalSegs = segUrls.length;
    const buffers: Uint8Array[] = new Array(totalSegs);
    const workers = Math.min(item.maxConnections || 6, totalSegs);
    let nextIdx = 0;
    let downloadedBytes = 0;
    const startTime = performance.now();

    callbacks.onUpdate(item.id, (prev) => ({
      ...prev,
      status: 'downloading',
      segments: createSegments(totalSegs * 500_000, workers, 0),
    }));

    const workerFn = async (workerSlot: number) => {
      while (nextIdx < totalSegs && !controller.signal.aborted) {
        const myIdx = nextIdx++;
        const segRes = await fetch(segUrls[myIdx], { signal: controller.signal });
        const buf = new Uint8Array(await segRes.arrayBuffer());
        buffers[myIdx] = buf;
        downloadedBytes += buf.byteLength;
        const elapsed = Math.max(0.1, (performance.now() - startTime) / 1000);
        const rate = downloadedBytes / elapsed;
        const doneCount = buffers.filter(Boolean).length;
        const estTotal = Math.round((downloadedBytes / doneCount) * totalSegs);

        callbacks.onUpdate(item.id, (prev) => ({
          ...prev,
          sizeBytes: estTotal,
          downloadedBytes,
          transferRateBps: rate,
          timeLeftSec: rate > 0 ? Math.max(0, (estTotal - downloadedBytes) / rate) : null,
          segments: prev.segments.map((s, idx) =>
            idx === workerSlot
              ? {
                  ...s,
                  downloadedBytes: s.downloadedBytes + buf.byteLength,
                  status: doneCount === totalSegs ? 'completed' : 'receiving',
                  speedBps: rate / workers,
                }
              : s
          ),
        }));
      }
    };

    await Promise.all(Array.from({ length: workers }, (_, i) => workerFn(i)));

    const blob = new Blob(buffers.filter(Boolean).map((b) => b.buffer as ArrayBuffer), {
      type: 'video/mp2t',
    });
    const blobUrl = URL.createObjectURL(blob);
    let completedItem: DownloadItem | null = null;
    callbacks.onUpdate(item.id, (prev) => {
      completedItem = {
        ...prev,
        status: 'complete',
        sizeBytes: downloadedBytes,
        downloadedBytes,
        transferRateBps: 0,
        timeLeftSec: 0,
        blobUrl,
        segments: prev.segments.map((s) => ({ ...s, status: 'completed', speedBps: 0 })),
      };
      return completedItem;
    });
    this.controllers.delete(item.id);
    if (completedItem) callbacks.onComplete(completedItem);
  }

  private startSimulated(item: DownloadItem, callbacks: EngineCallbacks): void {
    const total = Math.max(2_000_000, item.sizeBytes || 45_000_000);
    const connCount = Math.max(1, Math.min(16, item.maxConnections || 8));

    callbacks.onUpdate(item.id, (prev) => {
      const segs: SegmentState[] =
        prev.segments.length === connCount
          ? prev.segments.map((s) => ({
              ...s,
              status: s.downloadedBytes >= s.endByte - s.startByte + 1 ? 'completed' : 'receiving',
            }))
          : createSegments(total, connCount, prev.downloadedBytes / total);
      return {
        ...prev,
        sizeBytes: total,
        status: 'downloading',
        errorMessage: undefined,
        lastTryDate: new Date().toLocaleString(),
        segments: segs,
      };
    });

    const tickMs = 200;
    const timer = window.setInterval(() => {
      let finishedNow = false;
      let latestItem: DownloadItem | null = null;

      callbacks.onUpdate(item.id, (prev) => {
        if (prev.status !== 'downloading' && prev.status !== 'mixing') {
          return prev;
        }

        // Base speed ~10-16 MB/s unless speed limiter is active
        const limitBps = prev.speedLimitKbps ? prev.speedLimitKbps * 1024 : 13_500_000;
        const perTickBudget = (limitBps * tickMs) / 1000;

        const activeIndices = prev.segments
          .map((s, idx) => ({ s, idx }))
          .filter(({ s }) => s.downloadedBytes < s.endByte - s.startByte + 1);

        if (activeIndices.length === 0) {
          if (prev.hasAudioMix && prev.status !== 'mixing') {
            return { ...prev, status: 'mixing', transferRateBps: 0, timeLeftSec: 1 };
          }
          finishedNow = true;
          const summaryBlob = createSimulatedMediaReceiptBlob(prev);
          const blobUrl = prev.blobUrl || URL.createObjectURL(summaryBlob);
          latestItem = {
            ...prev,
            status: 'complete',
            downloadedBytes: prev.sizeBytes,
            transferRateBps: 0,
            timeLeftSec: 0,
            blobUrl,
            segments: prev.segments.map((s) => ({
              ...s,
              downloadedBytes: s.endByte - s.startByte + 1,
              status: 'completed',
              speedBps: 0,
            })),
          };
          return latestItem;
        }

        const perConnBudget = perTickBudget / activeIndices.length;
        let tickTotalBytes = 0;

        const nextSegs = prev.segments.map((seg) => {
          const cap = seg.endByte - seg.startByte + 1;
          if (seg.downloadedBytes >= cap) {
            return { ...seg, status: 'completed' as const, speedBps: 0 };
          }
          const jitter = 0.72 + Math.random() * 0.56;
          const delta = Math.min(cap - seg.downloadedBytes, Math.round(perConnBudget * jitter));
          tickTotalBytes += delta;
          const nextDl = seg.downloadedBytes + delta;
          return {
            ...seg,
            downloadedBytes: nextDl,
            status: nextDl >= cap ? ('completed' as const) : ('receiving' as const),
            speedBps: Math.round((delta * 1000) / tickMs),
          };
        });

        const totalDl = nextSegs.reduce((acc, s) => acc + s.downloadedBytes, 0);
        const rate = Math.round((tickTotalBytes * 1000) / tickMs);
        const timeLeft = rate > 0 ? Math.max(0, (prev.sizeBytes - totalDl) / rate) : null;

        return {
          ...prev,
          downloadedBytes: Math.min(prev.sizeBytes, totalDl),
          transferRateBps: rate,
          timeLeftSec: timeLeft,
          segments: nextSegs,
        };
      });

      if (finishedNow) {
        this.stop(item.id);
        if (latestItem) callbacks.onComplete(latestItem);
      }
    }, tickMs);

    this.simTimers.set(item.id, timer);
  }
}

function createSimulatedMediaReceiptBlob(item: DownloadItem): Blob {
  const info = [
    `StreamPulse Download Engine — Captured Stream Receipt`,
    `File Name: ${item.fileName}`,
    `Source URL: ${item.url}`,
    `Page URL: ${item.sourcePageUrl || 'Direct'}`,
    `Format: ${item.format || 'MP4'} ${item.resolution || ''}`,
    `Size: ${item.sizeBytes} bytes`,
    `Connections Used: ${item.maxConnections}`,
    `Note: Simulated web-player stream preset. Use the Browser Extension on live tabs or paste a CORS-accessible media URL to save raw binary video bytes.`,
  ].join('\n');
  return new Blob([info], { type: 'text/plain;charset=utf-8' });
}

export const downloadEngine = new MultiSegmentDownloadEngine();
