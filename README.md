<p align="center"><img src="site/img/icon.svg" width="72" height="72" alt="" /></p>

<h1 align="center">Spool</h1>

<p align="center">A free download manager for Windows, macOS and Linux. It catches what your browser downloads, pulls it over up to 32 connections at once, and picks up where it stopped.</p>

<p align="center">
  <a href="https://github.com/ficcc/spool/releases/latest/download/Spool-setup.exe"><strong>Download for Windows</strong></a> ·
  <a href="https://github.com/ficcc/spool/releases/latest/download/Spool.dmg"><strong>macOS</strong></a> ·
  <a href="https://github.com/ficcc/spool/releases/latest/download/Spool.AppImage"><strong>Linux</strong></a> ·
  <a href="https://chromewebstore.google.com/detail/spool/dbfballmknbkpfeikhfgegihmgffhcep">Add the browser extension</a> ·
  <a href="https://ficcc.github.io/spool/">Website</a> ·
  <a href="https://ficcc.github.io/spool/privacy.html">Privacy</a>
</p>

![Spool's main window: a list of downloads, with a paused disc image selected and its eight parts stopped at their own points](site/img/main-window.png)

## What it does

- **Catches your browser's downloads.** While Spool is running, Chrome, Edge and Brave hand every file to it. Hold Alt while you click to let the browser keep one, or switch catching off for a site.
- **Up to 32 connections at once.** Plain files are split into parts that download side by side (16 by default, 1 to 32), with an optional speed limit.
- **Stops where you stop.** Pause a download, quit Spool, restart the PC: each part carries on from the byte it reached.
- **Videos and audio from YouTube and 1000+ sites**, through [yt-dlp](https://github.com/yt-dlp/yt-dlp), with the quality list and real sizes before you start. Streams (HLS and DASH) are joined into one MP4 by [ffmpeg](https://ffmpeg.org).
- **Torrents, built in.** Magnets and `.torrent` files run on an embedded engine with a qBittorrent-style panel: live peers, per-file selection, trackers, recheck/reannounce, seeding limits, UPnP, a stable listening port and speed limits.
- **Grab links, organised by format.** List every file on a page and pick by category and exact format (JPG, PNG, MP4, PDF, ZIP and more), with counts, sizes and Select all/none per group.
- **A list you can keep in order.** Search by name, site, folder or tag, sort by date, name or size, and tick several downloads to pause, resume, cancel or remove them together. Give downloads a category and tags; your files stay where they are.
- **Quiet hours.** Set weekly times when downloads slow down or pause, or limit everything for 15 minutes, an hour or until you turn it off. Pause all and Resume all are in the window and the tray.
- **Every download gets its own window**: confirm the name, quality, folder and connections, then watch it there or hide it to the tray.
- **Schedule** a download for later, and start Spool when you sign in so schedules run.
- **Your login comes along.** Files you can open in the browser download too: the site's cookies go with that one download and are never stored.
- **Asks before it updates.** When it opens, and twice a day while it runs, Spool checks for a new version of itself and of yt-dlp, and asks. Nothing installs by itself; a Spool update installs in a few seconds, and downloads running at the time carry on after it.

## Install

1. Install the app:
   - **Windows 10 and 11:** download [`Spool-setup.exe`](https://github.com/ficcc/spool/releases/latest/download/Spool-setup.exe) and run it. It installs for your Windows user only, without admin rights. The installer isn't code-signed yet, so Windows SmartScreen may warn you: choose **More info**, then **Run anyway**.
   - **macOS 10.15 or later** (Apple silicon and Intel): download [`Spool.dmg`](https://github.com/ficcc/spool/releases/latest/download/Spool.dmg), open it and drag Spool to Applications. The app isn't signed by Apple, so Gatekeeper stops it the first time: right-click Spool in Applications, choose **Open**, then **Open** again.
   - **Linux** (64-bit Intel or AMD): [`Spool.deb`](https://github.com/ficcc/spool/releases/latest/download/Spool.deb) for Debian and Ubuntu (`sudo apt install ./Spool.deb`), or [`Spool.AppImage`](https://github.com/ficcc/spool/releases/latest/download/Spool.AppImage) for other distributions (`chmod +x Spool.AppImage`, then run it). The tray icon needs libayatana-appindicator, which most desktops have.

   The macOS and Linux versions are newer than the Windows one. If something doesn't work, [open an issue](https://github.com/ficcc/spool/issues).
2. Open Spool once, so your browsers learn where it is. Then add the browser extension from the [Chrome Web Store](https://chromewebstore.google.com/detail/spool/dbfballmknbkpfeikhfgegihmgffhcep) (it works in Chrome, Edge and Brave, and updates itself). The store version leaves out YouTube, Instagram and the other big video sites; for those, load the full [`spool-extension.zip`](https://github.com/ficcc/spool/releases/latest/download/spool-extension.zip) in Developer mode instead. The [step-by-step guide](https://ficcc.github.io/spool/extension.html) has pictures.
3. The first time Spool opens, it offers to set up its video tools (yt-dlp, ffmpeg and a small JavaScript runtime). Nothing downloads until you say yes. Plain files work without them.

Spool used to be called StreamPulse. Installing Spool removes StreamPulse first and keeps your downloads list and settings.

## Privacy

Spool has no servers, no accounts and no analytics. It connects only to the sites you download from, to GitHub to check for and fetch updates and tools (on a Mac, ffmpeg comes from ffmpeg.martin-riedl.de), and, when you use torrents, to trackers and the people sharing them. The extension talks only to the Spool app on the same computer. The [privacy policy](https://ficcc.github.io/spool/privacy.html) lists everything it reads, keeps and sends.

## Build it yourself

You need [Node.js](https://nodejs.org) 22 and [Rust](https://rustup.rs) (stable), plus:

- **Windows 10 or 11:** the [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) runtime (already on Windows 11).
- **macOS:** the Xcode command line tools (`xcode-select --install`).
- **Linux:** WebKitGTK and the tray library, on Debian and Ubuntu: `sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev build-essential`.

```powershell
npm ci
npx tauri dev          # run it while you work on it
npx tauri build        # the installer lands in src-tauri/target/release/bundle/ (nsis, dmg, or deb and appimage)
node scripts/package-extension.mjs   # the extension zips land in release\
```

| Folder | What's in it |
| --- | --- |
| `src-tauri/` | The app in Rust (Tauri 2), for Windows, macOS and Linux: the download engines, the yt-dlp and ffmpeg runner, the tray, and the link to the browser extension. |
| `src/desktop/` | The app's windows, in React. |
| `extension/` | The browser extension (Manifest V3). |
| `site/` | The website, published to GitHub Pages. |
| `store/` | What to submit to the Chrome Web Store and Edge Add-ons. |
| `scripts/` | Release helpers: version check and extension packaging. |

## Releasing

1. Put the new version number in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `package.json` and `extension/manifest.json`, and add a section for it at the top of `CHANGELOG.md`. `node scripts/check-version.mjs` shows what each file says.
2. Commit, then tag and push: `git tag v1.0.1` and `git push origin v1.0.1`.
3. GitHub Actions builds the Windows installer, the macOS disk image, the Linux AppImage and .deb, and both extension zips, and puts them on one draft release with the changelog section as its notes. Check it and press **Publish**. The website's download buttons always point at the newest published release.

## Good to know

- **DRM:** videos protected with DRM (Netflix, Disney+, Prime Video and the like) can't be saved.
- **File hosts:** on sites like 1fichier and Rapidgator, the wait and the captcha stay in your browser; Spool takes over when the file starts. Their free-account limits still apply.
- **Sites' terms:** some sites, YouTube included, don't allow downloading in their terms. Keep downloads for your own use, and respect the people who made them.

## Licence

[MIT](LICENSE). Spool runs [yt-dlp](https://github.com/yt-dlp/yt-dlp) (Unlicense), [ffmpeg](https://ffmpeg.org) (GPL builds from [yt-dlp/FFmpeg-Builds](https://github.com/yt-dlp/FFmpeg-Builds) on Windows and Linux, and from [ffmpeg.martin-riedl.de](https://ffmpeg.martin-riedl.de) on macOS) and [QuickJS](https://github.com/quickjs-ng/quickjs) (MIT) as separate programs, downloaded from their own releases when you agree. The extension includes a GPL build of [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) (GPL-2.0-or-later, see `extension/ffmpeg/NOTICE.txt`), used only to save streams when the app isn't installed.

Spool isn't affiliated with YouTube, Google, Microsoft or any site it downloads from.
