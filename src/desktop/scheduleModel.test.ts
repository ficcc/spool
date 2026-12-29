import { describe, expect, it } from 'vitest';
import { minuteToTime, newSpeedWindow, scheduleSummary, timeToMinute, validateSchedule, windowActiveNow } from './scheduleModel';

describe('schedule editor rules', () => {
  it('converts times to and from minutes', () => {
    expect(minuteToTime(0)).toBe('00:00');
    expect(minuteToTime(22 * 60 + 5)).toBe('22:05');
    expect(minuteToTime(1439)).toBe('23:59');
    expect(timeToMinute('22:05')).toBe(1325);
    expect(timeToMinute('24:00')).toBeNull();
    expect(timeToMinute('nope')).toBeNull();
  });

  it('accepts a new default window and rejects missing days or bad times', () => {
    const rule = newSpeedWindow();
    expect(validateSchedule([rule])).toBe('');
    expect(validateSchedule([{ ...rule, days: [] }])).toMatch(/weekday/);
    expect(validateSchedule([{ ...rule, startMinute: 1440 }])).toMatch(/times/);
    expect(validateSchedule([{ ...rule, downloadKbps: -1 }])).toMatch(/download/);
    expect(validateSchedule([rule, { ...rule }])).toMatch(/same id/);
  });

  it('recognises local-time windows for the active summary', () => {
    const rule = { ...newSpeedWindow(), days: [1], startMinute: 1320, endMinute: 420, downloadKbps: 256, uploadKbps: 64 };
    const mondayLate = new Date(2026, 0, 5, 23, 30);
    const tuesdayEarly = new Date(2026, 0, 6, 6, 0);
    expect(windowActiveNow(rule, mondayLate)).toBe(true);
    expect(windowActiveNow(rule, tuesdayEarly)).toBe(true);
    expect(scheduleSummary([rule], mondayLate)).toBe('Active now: download 256 KB/s, upload 64 KB/s.');
    expect(scheduleSummary([{ ...rule, pause: true }], mondayLate)).toBe('A pause window is active now.');
    expect(scheduleSummary([rule], new Date(2026, 0, 5, 12, 0))).toBe('No window is active now.');
  });
});
