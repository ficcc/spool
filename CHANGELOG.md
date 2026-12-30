# Changelog

Each release's notes are taken from its section here by the release workflow.

## 1.1.1

Torrents that would not start, and two download popups where there should be one. The popup fixes need this version of the browser extension too.

- **One popup per download.** While Spool is running and catching downloads, only Spool's window opens and the browser's own download popup stays hidden. That covers every download in that browser profile, so files the browser keeps (a site you switched off, or Alt-click) are listed on its downloads page (Ctrl+J). If your browser is set to ask where to save each file, its Save As window waits too: it opens only if the file goes back to the browser, or if Spool's window is still waiting for your answer after 15 seconds.
- **A closed Spool stays closed.** When Spool isn't running, the browser downloads as usual and no longer starts Spool. If you quit Spool while its window is still asking, the browser finishes the file.
- **Closing the window means no.** Closing Spool's window without pressing Start now cancels the download. Before, the browser quietly downloaded the file anyway.
- **Stuck downloads.** Catching the same file twice, or a file with a stray `%` in its address, no longer leaves a paused copy behind in the browser.
- **Torrents start again.** When Windows or another program had taken the network port the torrent engine used last time, the engine refused to start (error 10013). It now picks another port.
- **Outdated extension notice.** Spool now always learns which version of the browser extension you have, also when it starts after the browser. So the notice about an outdated copy loaded from a folder no longer goes missing.

## 1.1.0

Finding, sorting and labelling downloads, speed limits that follow the clock, and a long list of fixes.

- **Search, sort and do things in bulk.** Every list, Torrents included, has a search box and a sort order. Tick several downloads to pause, resume, start, cancel or remove them together. Removing never deletes your files.
- **Categories and tags.** Choose **Labels…** from a download's menu. Categories appear in the sidebar, tags can be filtered, and search finds both. Files are never moved.
- **Speed schedule and quiet hours.** In Settings, set weekly times with their own download and upload limits, or pause downloads during them. **Temporary limit** at the top of the window slows everything for 15 minutes, an hour or until you turn it off.
- **Pause all holds the queue.** Waiting downloads no longer start after Pause all, and Resume all brings back only the downloads that Pause all stopped.
- **See what each file is.** Downloads show the page's picture or the site's icon, or a mark for their type. For this, the extension now passes on the addresses of the page's preview picture and icon with a download.
- **File names and types.** Names like `ubuntu-24.04` keep their last part, and a file of unknown type is no longer saved as `.mp4`.
- **Scheduling.** Scheduled downloads have **Change time**, queued ones have **Start now**, and an empty or past time no longer starts a download at once.
- **Settings.** Quick changes no longer undo each other, the after-download command keeps every letter and runs as typed, and problems are shown.
- **Clearer errors and layout.** Actions that fail now say so, missing files and folders are reported, and buttons no longer run off the edge of small windows.

## 1.0.7

Spool now has a built-in torrent engine, faster downloads, a clearer Grab links window and a tidier interface.

- **A new torrent engine.** Torrents run inside Spool on [librqbit](https://github.com/ikatson/rqbit) instead of a separate aria2 process: far more peers and much faster speeds on the same torrent, with no extra engine to install. Existing torrent jobs resume on upgrade.
- **A torrent panel like qBittorrent's.** Every torrent has the full panel: details, live peers (client, TCP/uTP, country, download/upload speeds and totals), files with per-file selection, trackers with an editor, recheck, reannounce, export `.torrent`, force start, and Pause/Resume/Cancel/Remove. **Remove** keeps your files; **Remove and delete files** asks first and deletes only that torrent's files and empty folders.
- **Seeding under your control.** Finished torrents keep sharing by default. Stop or start seeding per torrent, set a seed ratio or seed time limit, override a limit with Start seeding, and choose **Stop seeding after download** in Settings.
- **Speed and connectivity.** UPnP is on by default; the listening port defaults to 6881 (with automatic fallback and a warning if it is busy); up to 1000 peers can connect per torrent; a peer blocklist URL, optional SOCKS5 proxy, live upload/download limits and country codes for peers are available in Settings.
- **Torrents ask first.** Torrents follow **Ask before every download**: the window shows the torrent's name, total size, files and folder before anything starts, so you can untick files and choose where they go. Magnets, `.torrent` files, drag-and-drop and `.torrent` links all use the same window.
- **Faster file and video downloads.** Connections per download now default to 16 and go up to 32, used by both plain ranged downloads and yt-dlp's concurrent fragments.
- **Grab links organises every format.** Files are grouped into Images, Videos, Audio, Documents, Archives, Programs and Other, with exact-format chips (JPG, PNG, MP4, PDF, ZIP and more), per-group counts and sizes, and Select all/none for each group. Selection is kept across filters and search. The Grab window also uses the new full-page layout.
- **A tidier interface.** Settings no longer sits in a narrow left-hand column: it fills the page, with two columns on wide windows. Pages share the same centred frame, margins, headers and panel spacing; the torrent actions sit in one full-width row; the download, pre-start and Grab windows share the same spacing and dialogs.
- The browser extension's features are unchanged in this release; its package is rebuilt as 1.0.7 for the shared release.

## 1.0.6

Spool leads with files. Paste any link to download it, whether it's a file, a podcast or a video.

- **Files first:** the sidebar lists Files, Music and Videos in that order, and the paste box asks for any link to download.
- **Quieter main window:** the video tools warning shows only while a video download is waiting, and the yt-dlp status in the top bar is gone.
- **Home page:** the examples start with a file host and a podcast, with YouTube last.

## 1.0.5

Spool now updates itself, and videos from the big sites download whole. Install this version by hand, once: from now on, Spool offers each new version itself.

- **Updates:** when a new version of Spool is out, the main window (and the tray menu) says so. Press **Install and restart**: it downloads, installs in a few seconds, and Spool opens again, with any downloads that were running carrying on. **Later** hides it until Spool next opens. Spool checks when it opens and twice a day while it runs; switch this off in Settings, where **Check now** also is. Each update is signed, and Spool installs only updates signed by the project. On Linux, the AppImage updates itself; a .deb install is told about the new version and offered the download.
- **The browser extension is on the [Chrome Web Store](https://chromewebstore.google.com/detail/spool/dbfballmknbkpfeikhfgegihmgffhcep)**, for Chrome, Edge and Brave, and updates itself from there. Spool's "Browser not connected" button and its Settings now open the store page. The store version leaves out YouTube, Instagram and the other big video sites; the full version still loads from its folder in Developer mode. When the extension you loaded from a folder is older than Spool, the main window says so and how to reload it.

- **Facebook, TikTok, X, Twitch, Dailymotion, Vimeo, SoundCloud and Bandcamp:** the video (or track) you're watching is listed once, by its page link, as "Facebook · best quality" and so on, and saves as one file with picture and sound at the best quality the site offers, with your login for that site. In a Facebook, TikTok or X feed, each video you play is listed by its post. Before, these sites listed nothing (most Facebook videos, Twitch clips, SoundCloud, Bandcamp), or a long list of pieces that saved without sound, with adverts among them.
- **Twitch live channels** list only the live stream, not the adverts before it.
- **Adverts** that pages play before or inside their videos are no longer listed, on any site.
- **Reddit:** its videos are listed as one ordinary file again, with picture and sound, instead of as a stream that failed to save.
- Vimeo videos that are locked against copying (DRM) aren't listed: no downloader can save them. Vimeo and Facebook only let some videos be downloaded when you're logged in to them.

## 1.0.4

Grab links: pick files from a page and download them a few at a time. This release updates both the app and the browser extension: install the new Spool, then download the new `spool-extension.zip`, or if you loaded the extension from a folder, replace that folder and press the reload arrow on Spool in your browser's extensions page.

- **Grab links:** right-click a page and choose **Grab links with Spool** (or press **Grab links** in the extension's toolbar popup). Spool opens a window listing every file the page links to or shows: documents, archives, pictures, videos, audio and programs, each with its size. Pictures and videos show a thumbnail (videos a frame and their length); hover one to see it bigger, or switch pictures and videos to a grid. Tick what you want and press Download: the files join your Downloads list and run a few at a time (3 by default, your choice), the rest waiting their turn. Signed-in and protected files come through, as Spool uses your login for those sites.
- **Grab links in the app:** a new **Grab links** section under Browser (and a **Grab links** button beside New download) lists the pages open in your browser; press Grab links on one to pick its files.
- **The floating bubble on video pages** is now just the Spool logo, with the number of videos found. Click it to open the Download bar, click again to close it. Drag it anywhere: it stays where you put it on every site, and opens towards the middle of the screen. While a download from that page runs, a ring around the logo shows its progress.
- **Spool's windows come to the front:** pressing Download (or Grab links) in the browser brings the new Spool window in front of the browser, instead of opening behind it.
- **Waiting their turn:** downloads from a grab show "In line" under Downloading, with **Start now** to run one straight away. Pause takes one out of the line; Resume puts it back.

## 1.0.3

Instagram downloads work. This release updates the browser extension: download the new `spool-extension.zip`, or if you loaded the extension from a folder, replace that folder and press the reload arrow on Spool in your browser's extensions page.

- **Reels and posts:** on Instagram, Spool lists the video you're watching as "Instagram · best quality" and saves it as one file with picture and sound. Before, it listed pieces of the video that saved without sound or not at all.
- **Stories:** the story you're watching is listed as "Story by" and the account's name, and saved as one file, with your Instagram login. (yt-dlp can't download Instagram stories at the moment, so Spool takes the story's file from the page itself.)
- **Fewer broken entries on Instagram and Facebook:** the slices their players load are no longer listed as videos.
- The app itself only has a new version number.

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
