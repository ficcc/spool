# Publishing the extension to the stores

Everything the Chrome Web Store and Edge Add-ons ask for, ready to paste. Upload the **store** package:
it has no `key` in its manifest (the store gives the extension its own ID) and it leaves out YouTube,
which the Chrome Web Store doesn't allow extensions to download from. Spool for Windows still
downloads YouTube links pasted into the app.

## The signing key

The extension's private key is `spool-extension-key.pem`, kept **outside** the repository (on the
maintainer's PC in `Documents\Spool private keys`). Its extension ID is `dbfballmknbkpfeikhfgegihmgffhcep`,
which Spool for Windows already trusts. Back the key up somewhere safe and private; never commit it,
attach it to a release or share it. `*.pem` is in `.gitignore`.

## Before you start

1. Publish the website first: the stores check that the privacy policy link opens.
   Privacy policy: `https://ficcc.github.io/spool/privacy.html`
2. Build the packages, pointing at the key:
   `node scripts/package-extension.mjs --key "C:\Users\<you>\Documents\Spool private keys\spool-extension-key.pem"`

## Chrome Web Store: the first upload keeps the ID

The extension talks to Spool for Windows, and the app only answers extension IDs it knows. Uploading
the key with the first version makes the store keep the same ID, so the store version works with the
app straight away:

1. **First upload only:** upload `release/spool-extension-<version>-store-with-key.zip`. It is the store
   package with `key.pem` in its root. Never publish this zip anywhere else.
2. Check the item's ID in the dashboard. It should be `dbfballmknbkpfeikhfgegihmgffhcep`. If it's
   different, add the new ID to `EXTENSION_IDS` in `src-tauri/src/register.rs` and release the app
   before you submit.
3. **Every later update:** upload the plain `release/spool-extension-<version>-store.zip` (each GitHub
   release has it too). The key isn't needed again.

## Edge Add-ons: a new ID

Edge Add-ons ignores `key.pem` and gives the extension its own ID. Upload the plain store zip as a
**draft**, add the ID the dashboard shows to `EXTENSION_IDS` in `src-tauri/src/register.rs`, release
the app, then submit. Until that app version ships, the Edge store version installs fine but says
Spool isn't installed, and saves plain videos through the browser itself.

## Chrome Web Store

Developer dashboard: https://chrome.google.com/webstore/devconsole (upload the with-key zip the first time, see above)

### Store listing

| Field | What to enter |
| --- | --- |
| Title | `Spool` (from the manifest) |
| Summary | from the manifest: `Spots videos and catches file downloads in Chrome and Edge, and hands them to the Spool download manager for Windows.` |
| Description | the text in [listing.md](listing.md) |
| Category | Tools |
| Language | English |
| Store icon | `extension/icons/icon128.png` |
| Screenshots (1280×800) | `store/images/screenshot-1-player-bar.png`, `screenshot-2-catches-downloads.png`, `screenshot-3-download-window.png` |
| Small promo tile (440×280) | `store/images/promo-small-440x280.png` |
| Marquee promo tile (1400×560) | `store/images/promo-marquee-1400x560.png` |
| Homepage URL | `https://ficcc.github.io/spool/` |
| Support URL | `https://github.com/ficcc/spool/issues` |

### Privacy practices

**Single purpose:**

> Spool finds the videos and files on the pages you visit and hands the ones you choose, and the files your browser starts downloading, to the Spool download manager on your computer. Without the app, it saves plain videos through the browser's own downloads.

**Permission justifications:** paste each from [permissions.md](permissions.md).

**Remote code:** No, I am not using remote code. (Everything runs from the package; the ffmpeg
WebAssembly file is inside it.)

**Data usage:** tick these, and only these:

- **Authentication information**: a site's cookies are passed to the Spool app on the same computer with a download from that site, so files the person can open in the browser download too. They are not stored.
- **Web history**: the titles and addresses of open tabs with videos are passed to the Spool app on the same computer, to list what can be downloaded.
- **Website content**: the addresses of videos and files on the pages visited, to list them.

Then tick all three certifications: not sold to third parties, not used for purposes unrelated to the
single purpose, not used to decide creditworthiness or for lending.

**Privacy policy URL:** `https://ficcc.github.io/spool/privacy.html`

### Distribution

Public, all regions. Free.

### Review notes (if asked)

> The extension works on its own (it saves plain video files through the browser's downloads) and, with the free Spool app for Windows installed (https://github.com/ficcc/spool/releases/latest), hands downloads to it over native messaging. To test: open a page with an HTML5 video, such as https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8 or any site with an MP4; the Spool bar appears on the player; press Download. The popup lists the videos found on the page.

## Edge Add-ons

Partner Center: https://partner.microsoft.com/dashboard/microsoftedge/overview

Upload the same store zip. The fields match the Chrome Web Store's: use the same description,
screenshots, small promo tile (440×280), and the privacy policy URL. Edge asks for:

| Field | What to enter |
| --- | --- |
| Category | Productivity |
| Search terms | download manager, video downloader, resume downloads, pause downloads, HLS, DASH, Windows |
| Notes for certification | the review notes above |

## Every update

1. Raise the version in `extension/manifest.json` (and the app's files, see the main README).
2. `node scripts/package-extension.mjs`, then upload the new store zip in each dashboard and submit.
