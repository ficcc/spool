import type { SpeedWindow } from './api';

export const WEEKDAYS: { day: number; short: string; name: string }[] = [
  { day: 1, short: 'M', name: 'Monday' },
  { day: 2, short: 'T', name: 'Tuesday' },
  { day: 3, short: 'W', name: 'Wednesday' },
  { day: 4, short: 'T', name: 'Thursday' },
  { day: 5, short: 'F', name: 'Friday' },
  { day: 6, short: 'S', name: 'Saturday' },
  { day: 7, short: 'S', name: 'Sunday' },
];

export function newSpeedWindow(): SpeedWindow {
  const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `window-${Date.now()}-${Math.random()}`;
  return {
    id,
    days: [1, 2, 3, 4, 5],
    startMinute: 22 * 60,
    endMinute: 7 * 60,
    downloadKbps: 0,
    uploadKbps: 0,
    pause: false,
    enabled: true,
  };
}

export function minuteToTime(minute: number): string {
  const safe = Math.max(0, Math.min(1439, Math.floor(minute)));
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}

export function timeToMinute(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

export function validateSchedule(windows: SpeedWindow[]): string {
  const ids = new Set<string>();
  for (const rule of windows) {
    if (!rule.id.trim()) return 'A schedule window has no id. Try removing it and adding it again.';
    if (ids.has(rule.id)) return 'Two schedule windows have the same id.';
    ids.add(rule.id);
    if (!rule.days.length || rule.days.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) return 'Choose at least one weekday for every window.';
    if (!Number.isInteger(rule.startMinute) || !Number.isInteger(rule.endMinute) || rule.startMinute < 0 || rule.startMinute > 1439 || rule.endMinute < 0 || rule.endMinute > 1439) {
      return 'Every schedule window needs valid start and end times.';
    }
    for (const [label, value] of [
      ['download', rule.downloadKbps],
      ['upload', rule.uploadKbps],
    ] as const) {
      if (!Number.isInteger(value) || value < 0 || value > 1_000_000) return `The ${label} limit must be a whole number from 0 to 1,000,000 KB/s.`;
    }
  }
  return '';
}

/** Same day/time semantics as the backend, for the Settings summary. */
export function windowActiveNow(rule: SpeedWindow, now = new Date()): boolean {
  if (!rule.enabled) return false;
  const day = ((now.getDay() + 6) % 7) + 1;
  const minute = now.getHours() * 60 + now.getMinutes();
  const previous = day === 1 ? 7 : day - 1;
  if (!rule.days.includes(day) && !rule.days.includes(previous)) return false;
  if (rule.startMinute === rule.endMinute) return rule.days.includes(day);
  if (rule.startMinute < rule.endMinute) return rule.days.includes(day) && minute >= rule.startMinute && minute < rule.endMinute;
  return (rule.days.includes(day) && minute >= rule.startMinute) || (rule.days.includes(previous) && minute < rule.endMinute);
}

function lowestPositive(values: number[]): number {
  return values.filter((value) => value > 0).reduce((lowest, value) => (lowest === 0 ? value : Math.min(lowest, value)), 0);
}

export function scheduleSummary(windows: SpeedWindow[], now = new Date()): string {
  const active = windows.filter((rule) => windowActiveNow(rule, now));
  if (active.length === 0) return 'No window is active now.';
  if (active.some((rule) => rule.pause)) return 'A pause window is active now.';
  const download = lowestPositive(active.map((rule) => rule.downloadKbps));
  const upload = lowestPositive(active.map((rule) => rule.uploadKbps));
  const parts = [];
  if (download) parts.push(`download ${download} KB/s`);
  if (upload) parts.push(`upload ${upload} KB/s`);
  return parts.length ? `Active now: ${parts.join(', ')}.` : 'A speed window is active now.';
}
