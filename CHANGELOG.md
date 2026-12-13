# Changelog

Each release's notes are taken from its section here by the release workflow.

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
