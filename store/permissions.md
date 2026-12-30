# Permission justifications

Paste each into the matching box in the Chrome Web Store dashboard (Privacy practices). Every
permission below is used; none is asked for "just in case".

**webRequest**
To notice the video, audio and stream files (MP4, HLS, DASH) a page loads, by their content type, so they can be listed for download. Requests are only observed, never blocked or changed.

**tabs**
To know which tab a found video belongs to, show that tab's title and site icon on the download, and bring the right tab forward when the person picks a video in the Spool app.

**storage**
To keep the person's choices (whether the player button shows, which sites keep their own downloads) and, in session storage, the list of videos found on open tabs and recent downloads.

**downloads**
To take over a file download the browser starts and hand it to the Spool app (the browser's copy is cancelled only once the app is receiving the file; if the browser is set to ask where to save each file, that question waits meanwhile), and to save plain videos through the browser when the app isn't installed.

**downloads.ui**
To show one download popup instead of two. While the Spool app is running and catching downloads, its own window shows the download, so the browser's download popup is hidden. It is shown again as soon as the app closes or catching is switched off.

**contextMenus**
To add "Download with Spool" and "Download audio only with Spool" to the right-click menu on links, videos and audio, and "Download all detected media on this page".

**offscreen**
To join the pieces of a streamed video (HLS or DASH) into one file with the packaged ffmpeg WebAssembly module, in an offscreen document, when the Spool app isn't installed.

**declarativeNetRequestWithHostAccess**
Some sites refuse a video request without the page it came from. For a download the extension makes itself, a session rule adds that page as the Referer header on the extension's own requests to that file's site (never on the person's browsing), and the rule is removed when the download ends.

**nativeMessaging**
To talk to the Spool app for Windows on the same computer, which does the downloading. Nothing is sent anywhere else.

**cookies**
When the person downloads a file from a site they are signed in to, that site's cookies go with the download to the Spool app on the same computer, so the file downloads as it would in the browser. Cookies are read only for the site of that download, at that moment, and are not stored.

**Host permission (all sites)**
Videos and downloads can be on any site the person visits, so the video finder and the player button need to run on every page. The extension reads only media addresses, page titles and preview pictures, and sends nothing over the internet itself.
