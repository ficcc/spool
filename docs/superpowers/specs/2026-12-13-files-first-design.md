# Spool leads with files — design (short)

Status: proposed, not approved. Nothing built yet. Not committed.

## Intent

Spool already downloads any file: plain files go through its own eight-connection engine, and pasting any web address starts a download. But the app is presented as a video app, so it reads like one. The fix is the order and the wording: Spool opens and reads as a general download manager, and video becomes one kind of download among others.

## Goals

- The paste box says it takes any link, and a plain file link starts as a file download with no video setup.
- The sidebar lists the file kinds first: Downloads, Files, Music, Videos, then Browser.
- The big "Set up video downloads" banner only appears when a video link is pasted or waiting, not for every user.
- The home page leads with a file example (the Ubuntu disc image is already the paste demo); the video material follows.
- Empty states describe any download, not only a video in the browser.

## Non-goals

- No new download-manager features (queues by type, folder rules, automatic sorting). That is the second option, for later.
- No change to the download engine, the browser extension's catching, or what the store build leaves out.

## Anti-goals

- Video downloads must not get harder. A YouTube link pasted for the first time still gets the setup prompt, and it still downloads.

## Approaches

1. **Reorder and reword (recommended).** Change the paste box, sidebar, banner, empty states and home page. Small, no new engine work, and easy to undo.
2. **A "download anything" mode switch.** A toggle in the paste box picks file or video. More controls for the user to learn, and the app would still start in video mode. Rejected: the app should decide from the link, not ask.

## Design (what changes)

- **Paste box:** placeholder becomes "Paste any link to download". Submit sends no `mode` for a link Spool can't tell is a video, so the backend decides from the link. Video links keep the current behaviour.
- **Sidebar:** the Kind group becomes Files, Music, Videos. Downloads stays first.
- **Setup banner:** the yt-dlp banner in the main window shows only when a video link is waiting or pasted. The yt-dlp version chip in the top bar moves into Settings, where the tool versions already are. (My call; say if you want it kept in the top bar.)
- **Empty states:** "Paste a link above, or click Download on a video in your browser" becomes "Paste any link above, or let your browser hand over a download."
- **Home page:** the hero and "How it works" lead with a file download. The YouTube example and the "Want YouTube too?" section stay, after it.

## What's left to the builder

- Exact copy. Keep it short and plain; the existing voice is the reference.
- Whether the job's `mode` field should change for plain files. Today a pasted zip is still sent with mode `video`, which only affects how the job is labelled internally. The builder checks whether any display depends on it before changing it.

## How it gets checked

- Home page: check it in the browser preview at desktop and mobile widths.
- App: run a test copy with `STREAMPULSE_PIPE` set, paste a plain file link and a video link, and confirm the sidebar order, the banner and the paste placeholder.
