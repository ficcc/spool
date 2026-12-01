# StreamPulse v2 — plan

Built overnight from the brainstorm of 2026-12-01. The user's decisions are marked **(you)**; everything else
is a call made while they slept, marked **(call)**, with the reason.

## What v2 adds

1. **Ask-first updates (you).** On every start the app shows "Checking for updates…", compares yt-dlp with
   its latest release, and asks before updating. A download that fails because yt-dlp is old shows
   "Update yt-dlp and try again"; nothing updates by itself. First run asks before fetching the tools
   (yt-dlp, ffmpeg, a JS runtime) **(call: setup is an install, so it is asked too)**. Plain files work
   without them.
2. **Pause and resume (you).** Plain files keep their partial file and each connection's position, so
   Resume continues where every part stopped, also after quitting the app or restarting the PC.
   yt-dlp downloads keep their temporary folder; Resume reruns yt-dlp on it and it continues its
   partial pieces **(call)**. Downloads running when the app closes come back as Paused, not Failed.
3. **Confirm window (you)**, one window per download that becomes its progress window after Start (you).
   It probes the link first: for videos, yt-dlp lists qualities with real sizes; for files, the
   server's size and name. Fields: name, quality, folder (Browse), link, connections. Buttons:
   Cancel, Schedule…, Start download. "Ask me before every download" can be switched off.
4. **Scheduling (you).** Start at a chosen time; missed times start when the app next runs; a
   Scheduled list in the sidebar; "Start StreamPulse with Windows" in Settings **(call: needed for
   schedules to fire)**.
5. **Catch every browser download (you)** with a per-site off switch (you). The extension pauses the
   browser's own download, hands it to StreamPulse with the page's cookies and referrer, and cancels
   the browser copy only once StreamPulse is receiving data; if StreamPulse can't take it, the browser
   download resumes **(call: single-use links on free file hosts must never be lost)**. Alt-click
   skips catching once **(call)**. Captchas and wait timers stay with the person.
6. **Browser logins (you).** The extension sends that site's cookies with every hand-over (as a
   cookies file for yt-dlp, a Cookie header for files), YouTube included, so members-only and
   age-restricted videos work. Nothing is stored. No in-app accounts yet (you: no premium accounts).
7. **New look (you):** true-black flat, one pulse orange (#ff7a33) on progress only, white pill primary,
   sidebar + thumbnail rows + right detail rail + "In your browser now" strip; the same look in the
   download window and the extension. Font: Segoe UI Variable **(call: Inter was flagged as overused;
   Segoe is Windows' own face, so the app feels native and needs no font files)**.
8. **Speed limit** per download (in the approved window) **(call: applies immediately to files; to
   yt-dlp downloads on the next resume)**.

## Out of scope tonight (call)

In-app accounts for file hosts, a self-updater for StreamPulse itself (the app only reports its own
version), the old IDM-style screens in the browser-tab build (left as they are; the desktop app uses
the new screens).

## Order of work

1. Engine: settings, job states (pending, paused, scheduled), resumable parts, yt-dlp pause/resume,
   scheduler, probe, start-with-Windows.
2. Engine: update check and ask-first flow, download windows, extension hand-over protocol, cookies.
3. Screens: main window and download window, settings, update prompt.
4. Extension: catching, new on-page bar, progress card, caught card, popup.
5. End-to-end test in Edge with the real app, then the NSIS installer.
