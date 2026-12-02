# Link grabber — design

Date: 2026-12-02. Status: approved in conversation ("looks right, go ahead"); the person handed the
remaining calls to Claude. Calls Claude made are marked **(call)**.

## Why

The person is often on a page full of files (course materials, a dataset page, a gallery) and wants
to see every file on it, pick the ones they want, and have Spool download them. It is IDM's "download
all links" list, in Spool's own look.

## Goals

- Works on the page you are on (no following links into other pages).
- Opens in its own Spool window, styled like the main window (title bar, heading, chips, list rows,
  a details panel on the right).
- Every file on the page in a list: kind tile, name, site · type, size. Type filters (All,
  Documents, Archives, Images, Videos, Audio, Programs, Other) and a name filter.
- Pictures and videos show a thumbnail (videos: a frame and their length; pictures: themselves and
  their size in pixels). Hover a thumbnail for a bigger preview.
- A Grid / List switch; Grid is offered for pictures and videos.
- Pick with tick boxes; Select all / Select none act on what the filters show.
- The picked files go to the normal Downloads list and run N at a time (default 3); the rest wait
  their turn. No confirm windows: the picker is the confirmation.

## Non-goals (for now)

Crawling deeper pages, pasting a list of links, numbered ranges (`file_[01-10].zip`), keeping the
site's folder structure, a headless browser. The extension already sees the page as rendered and
signed in, so a headless browser adds nothing.

## Anti-goals

- Forty confirm windows, or forty downloads at once.
- A second download engine: the grabbed files go through Spool's existing engine (connections,
  resume, retries, `name (2).ext` naming, the site's cookies and referrer).

## How it works

### Extension

- Right-click a page → **Grab links with Spool** **(call)**; and a **Grab links on this page** button in
  the toolbar popup **(call)**.
- The content script (top frame) collects `a[href]`, `img` (largest `srcset` entry), `video`/`audio`
  and their `source`s **(call: top frame only; frames are rare on file pages)**. Relative addresses are
  made absolute; `blob:`, `data:`, `javascript:` and `mailto:` are dropped; duplicates merge.
- A link counts as a file when its address ends in a known file type, or looks like a download
  (`/download`, `download=`, `attachment`, `file=`, `.php?id=`) — those are checked by the app and dropped
  when the server answers with a web page **(call)**.
- An `<img>` inside a link to a picture or video file is that link's preview, not its own entry.
- Tiny pictures (under 100 px either way), SVG/ICO, and pictures inside `header`/`nav`/`footer` are
  "part of the page" and start unticked **(call)**. Everything else starts ticked.
- The extension sends the list, the page title and address, the user agent and the cookies of the
  page's and the files' sites to the app (`grab` message). The native host starts Spool if it is not
  running, as it does for downloads.

### App (Rust)

- `grab.rs` keeps grab sessions in memory (never on disk, cookies included) and opens one window per
  grab (`grab-<id>`, `#/grab/<id>`). Closing the window forgets the session.
- Each item is checked with one ranged request, 6 at a time **(call)**: size, server file name,
  content type. Items that turn out to be web pages are dropped.
- Thumbnails, 3 at a time **(call)**: the page's own preview picture or the video poster when there is
  one; else the picture itself when it is under 10 MB **(call)**; else, for videos, one frame from ffmpeg
  (reads only the start; also gives the length) when ffmpeg is set up. Pictures are sent to the
  window as data URLs fetched with the page's cookies and referrer, so hotlink-protected pictures work.
- **Download** creates one job per picked file with `batch` (the grab's id) and `batchLimit`, status
  `queued`. A pump (every second) starts the oldest queued jobs of each batch while fewer than its
  limit are running. Names are made unique within the batch so two files never share a part file.

### Queued downloads elsewhere

- New status `queued` ("Waiting its turn"). It shows under Downloading in the main window with a
  **Start now** button. Pause takes it out of the line; Resume on a batch job puts it back in line
  **(call)**. Downloads queued when Spool quits come back paused, like running ones **(call)**.

### Look

Mockups v2–v4 (`.superpowers/brainstorm/…/link-picker-v4.html`). Built from the main window's own
classes and icons. The view (list/grid) and "at the same time" are remembered in the window's storage
**(call)**.

## Found while building

- New window labels need adding to `src-tauri/capabilities/default.json` (`grab-*`), or the window
  can't listen for updates or use its title-bar buttons.
- Updates to the window leave pictures out; each picture is sent once (`pictures` beside `session`),
  so a page full of pictures doesn't resend megabytes four times a second.
- The Downloads list gets a picture only when Spool already holds a small one (a video frame or a
  small preview): a web address would be fetched without the site's cookies, and big pictures would
  bloat `jobs.json`.

## Left to the builder

Exact heuristics thresholds, message sizes, error wording, and what to show when the extension can't
read the page (tabs opened before the extension was installed need a reload).
