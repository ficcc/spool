# Spool 1.0: install and use

Spool has two parts:

- **Spool for Windows** is the download manager. Its engine is written in Rust. It uses yt-dlp for YouTube and 1000+ other sites, and ffmpeg for joining picture and sound and for converting audio.
- **The browser extension** spots videos in Chrome or Edge, catches the files you download, and hands both to the app.

## 1. Install the app

Run `Spool_1.0.0_x64-setup.exe` from `app\src-tauri\target\release\bundle\nsis\`. It installs for your Windows user only, with no admin rights. Spool used to be called StreamPulse: if that is installed, the Spool installer removes it first and keeps your downloads list and settings.

The first time it opens, it asks to set up the video tools:
- **yt-dlp**, about 23 MB
- **ffmpeg**, about 140 MB, unless it's already on your PC
- **a small JavaScript runtime**, which YouTube needs

Nothing downloads until you press **Set up now**. Plain files download without these tools.

## 2. Add the extension

1. Open Spool on the [Chrome Web Store](https://chromewebstore.google.com/detail/spool/dbfballmknbkpfeikhfgegihmgffhcep) and press **Add to Chrome**. In Edge, first press **Allow extensions from other stores** at the top of the page.
2. Pin Spool so its icon stays visible. The app's top bar then says **Browser connected**.

The store version updates itself. It leaves out YouTube, Instagram, Facebook, TikTok, X, Twitch, Dailymotion, Vimeo, SoundCloud and Bandcamp. For those, load the full version instead:

1. Open `edge://extensions` (or `chrome://extensions`) and remove the store version if you added it.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the `extension` folder inside the Spool install folder. The app's **Settings → Show its folder** button opens it for you.

If you had the older StreamPulse extension loaded, remove it first.

## Using it

- **On a video:** a small dark bar appears on the player. **Download** or **Audio** opens Spool's download window.
- **The download window:** shows the name, quality (with real sizes), folder, link and connections. Press **Start download**, and the same window becomes that download's progress window. **Schedule…** starts it later instead.
- **File downloads:** any file you download in the browser is taken over by Spool, and a note on the page says so.
  - **On file sites** like Rapidgator or 1fichier, do the wait and the captcha in the browser as usual. Spool takes over when the file starts.
  - **To let the browser keep one download,** hold **Alt** while clicking the link.
  - **To let the browser keep a whole site's downloads,** switch catching off for that site in the extension's popup.
- **Logins:** your browser's login for a site goes with each download, so files and videos you're signed in for work, YouTube members-only included. Spool never stores your login.
- **Pause and Resume:** these work everywhere. Plain files continue from where each connection stopped, even after you quit the app or restart the PC. Videos continue from the pieces already downloaded.
- **The main window:**
  - your downloads, filtered by state or kind
  - "In your browser now", the videos in your open tabs
  - a details panel for the selected download
  - **Settings**
- **Closing the window:** Spool keeps running in the tray, so downloads and schedules carry on. Choose **Quit** from the tray icon to exit it.

## Updates

- **When it checks:** every time Spool opens, it shows "Checking for updates…" and looks for a newer yt-dlp.
- **It always asks:** if there is one, it asks before updating, and **Not now** waits until the next time the app opens.
- **When a download fails** because yt-dlp is out of date, the download offers **Update & retry**, again only when you press it.
- **The app itself** rarely needs an update. YouTube changes are fixed by yt-dlp.

## Settings worth knowing

- **Ask before every download.** Switch it off to start downloads straight away with the best quality.
- **Start Spool with Windows.** Turn this on if you schedule downloads, since the app must be running at the scheduled time.
- **Sites where the browser keeps its downloads.**
- **Connections, audio format (MP3 or M4A), speed limit, and the download folder.**

## Removing it

- **The app:** uninstall it in Windows Settings → Apps. This also removes its browser registration and its start-with-Windows entry.
- **The extension:** click Remove on its card on the extensions page.

## Limits

- **DRM:** videos protected with DRM (Netflix, Disney+, Prime Video and similar) can't be saved.
- **Free file hosts:** captchas and free-download waits stay with you in the browser. Their speed and one-connection limits still apply.
- **YouTube's terms:** downloading from YouTube is against them, so keep it for your own use.
