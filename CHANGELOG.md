# Changelog

Each release's notes are taken from its section here by the release workflow.

## 1.0.2

Spool for macOS and Linux.

- **macOS** (Apple silicon and Intel, macOS 10.15 or later): `Spool.dmg`. The app isn't signed by Apple yet, so the first time, right-click it in Applications and choose Open.
- **Linux** (64-bit Intel or AMD): `Spool.deb` for Debian and Ubuntu, or `Spool.AppImage` for other distributions.
- The browser extension works with Chrome, Edge, Brave and Chromium on all three systems.
- The macOS and Linux versions are new and have had less testing than the Windows one. If something doesn't work, please [open an issue](https://github.com/ficcc/spool/issues).
- Windows: no changes beyond the version number.

## 1.0.1

- Clear finished: one button above the downloads list takes saved, failed and cancelled downloads off the list. The files stay in your folder.
- Pages that refuse requests without knowing where they came from (error 403) now show their qualities: the first look at a link sends the same page address, browser identity and login as the download itself.
- When the qualities still can't be listed, the window says so in a quiet note and Start download tries the best quality, instead of a red error.
- Spool only suggests updating yt-dlp when a newer version really exists.

## 1.0.0

The first public release of Spool for Windows and its browser extension.

- Catches the files you download in Chrome and Edge and downloads them over up to 16 connections. Hold Alt while clicking to let the browser keep one, or switch catching off per site.
- Saves videos and audio from YouTube and 1000+ other sites, with the quality list and real sizes before you start.
- Pause and resume, even after quitting Spool or restarting the PC.
- Every download opens its own window: confirm the name, quality, folder and connections, then watch it there or hide it to the tray.
- Schedule a download for later, and start Spool with Windows so schedules run.
- Uses your browser's login for the site, so files you can open in the browser download too. Nothing is stored.
- Checks for a newer yt-dlp each time it opens and asks before updating. Nothing updates on its own.
