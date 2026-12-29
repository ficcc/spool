import { useEffect, useState } from 'react';
import { api, errorText, type Settings, type SpeedWindow } from './api';
import { keepDialogFocus } from './dialogFocus';
import { WEEKDAYS, minuteToTime, newSpeedWindow, timeToMinute, validateSchedule } from './scheduleModel';

function number(value: string): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}

export function SpeedScheduleDialog({ settings, close }: { settings: Settings; close: () => void }) {
  const [windows, setWindows] = useState<SpeedWindow[]>(() => (settings.speedWindows || []).map((w) => ({ ...w, days: [...w.days] })));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, close]);

  const change = (id: string, patch: Partial<SpeedWindow>) => setWindows((prev) => prev.map((w) => (w.id === id ? { ...w, ...patch } : w)));
  const toggleDay = (rule: SpeedWindow, day: number) =>
    change(rule.id, { days: rule.days.includes(day) ? rule.days.filter((d) => d !== day) : [...rule.days, day].sort() });

  function save() {
    const problem = validateSchedule(windows);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    void api.patchSettings({ speedWindows: windows }).then(close, (e) => {
      setBusy(false);
      setError(errorText(e, 'The speed schedule could not be saved.'));
    });
  }

  return (
    <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="schedule-h">
      <div className="dialog schedule-dialog" onKeyDown={keepDialogFocus}>
        <h2 id="schedule-h">Speed schedule</h2>
        <p>
          Uses this computer's local time. A window that ends before it starts crosses midnight. Pause stops downloads and the queue; seeding is governed by the upload limit. Video downloads may pause briefly when a limit changes.
        </p>
        <div className="schedule-list">
          {windows.length === 0 && <div className="notebox">No windows yet. Downloads use the normal Settings limits.</div>}
          {windows.map((rule, i) => (
            <div className={`schedrule ${rule.enabled ? '' : 'off'}`} key={rule.id}>
              <div className="schedrow">
                <b>Window {i + 1}</b>
                <label className="schedcheck">
                  <input type="checkbox" checked={rule.enabled} onChange={(e) => change(rule.id, { enabled: e.target.checked })} /> Enabled
                </label>
                <button type="button" className="btn text danger" onClick={() => setWindows((prev) => prev.filter((w) => w.id !== rule.id))}>
                  Remove
                </button>
              </div>
              <div className="dayrow" aria-label={`Days for window ${i + 1}`}>
                {WEEKDAYS.map(({ day, short, name }) => (
                  <button
                    type="button"
                    key={day}
                    className={`daybtn ${rule.days.includes(day) ? 'on' : ''}`}
                    aria-label={name}
                    aria-pressed={rule.days.includes(day)}
                    onClick={() => toggleDay(rule, day)}
                  >
                    {short}
                  </button>
                ))}
                <label className="schedcheck pausecheck">
                  <input type="checkbox" checked={rule.pause} onChange={(e) => change(rule.id, { pause: e.target.checked })} /> Pause downloads
                </label>
              </div>
              <div className="schedtimes">
                <label>
                  From
                  <input
                    type="time"
                    aria-label={`Start time for window ${i + 1}`}
                    value={minuteToTime(rule.startMinute)}
                    onChange={(e) => {
                      const m = timeToMinute(e.target.value);
                      if (m !== null) change(rule.id, { startMinute: m });
                    }}
                  />
                </label>
                <label>
                  To
                  <input
                    type="time"
                    aria-label={`End time for window ${i + 1}`}
                    value={minuteToTime(rule.endMinute)}
                    onChange={(e) => {
                      const m = timeToMinute(e.target.value);
                      if (m !== null) change(rule.id, { endMinute: m });
                    }}
                  />
                </label>
                <label>
                  Download KB/s
                  <input
                    type="number"
                    min={0}
                    max={1_000_000}
                    aria-label={`Download limit for window ${i + 1}`}
                    value={rule.downloadKbps}
                    disabled={rule.pause}
                    onChange={(e) => change(rule.id, { downloadKbps: number(e.target.value) })}
                  />
                </label>
                <label>
                  Upload KB/s
                  <input
                    type="number"
                    min={0}
                    max={1_000_000}
                    aria-label={`Upload limit for window ${i + 1}`}
                    value={rule.uploadKbps}
                    disabled={rule.pause}
                    onChange={(e) => change(rule.id, { uploadKbps: number(e.target.value) })}
                  />
                </label>
              </div>
              <div className="tnote">Start and end the same means all day. 0 KB/s means no extra limit.</div>
            </div>
          ))}
        </div>
        <button type="button" className="btn" onClick={() => setWindows((prev) => [...prev, newSpeedWindow()])}>
          Add window
        </button>
        {error && (
          <div className="errbox" role="alert">
            {error}
          </div>
        )}
        <div className="buttons">
          <button className="btn" autoFocus disabled={busy} onClick={close}>
            Cancel
          </button>
          <span className="spacer" />
          <button className="btn primary" disabled={busy} onClick={save}>
            {busy ? 'Saving…' : 'Save schedule'}
          </button>
        </div>
      </div>
    </div>
  );
}
