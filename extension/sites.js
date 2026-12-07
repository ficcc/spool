// The big video sites Spool downloads by page link. Their players never load one whole file:
// picture and sound come separately, in small pieces, often with adverts in between, so what the
// network shows is a confusing list that saves without sound. On these sites Spool lists the
// video by its own page link instead, and yt-dlp downloads it (picture and sound joined, best
// quality, with the person's login for the site). Used by the content script (which link is the
// video on screen) and the background (which caught files to leave off the list).
// YouTube and Instagram have their own code in content.js; Reddit is left to the caught files,
// which are whole, because yt-dlp needs a Reddit login.
(function () {
  const clean = (title, ...tails) => {
    let t = (title || '').replace(/^\(\d+\+?\)\s*/, '').trim();
    for (const re of tails) t = t.replace(re, '').trim();
    return t;
  };

  // SoundCloud addresses that are not a track: /<user>/<one of these>, or /<one of these>.
  const SC_NOT_USER = new Set(['discover', 'stream', 'feed', 'search', 'you', 'upload', 'settings', 'messages', 'notifications', 'charts', 'pages', 'people', 'terms-of-use', 'mobile', 'signin', 'logout', 'tags', 'stations', 'artist']);
  const SC_NOT_TRACK = new Set(['tracks', 'albums', 'sets', 'reposts', 'likes', 'followers', 'following', 'popular-tracks', 'comments', 'spotlight', 'sounds', 'recommended', 'playlists']);

  const SITES = [
    {
      name: 'Facebook',
      host: /(^|\.)(facebook\.com|fb\.watch)$/i,
      link(u) {
        const p = u.pathname;
        if (/^\/watch\/?$/.test(p) || p === '/video.php') {
          const v = u.searchParams.get('v');
          return v && /^\d+$/.test(v) ? `https://www.facebook.com/watch/?v=${v}` : '';
        }
        let m = p.match(/^\/reel\/(\d+)/);
        if (m) return `https://www.facebook.com/reel/${m[1]}/`;
        m = p.match(/^\/[^/]+\/videos\/(?:[^/]+\/)?(\d+)/);
        if (m) return `https://www.facebook.com/watch/?v=${m[1]}`;
        m = p.match(/^\/share\/(v|r)\/([\w-]+)/);
        if (m) return `https://www.facebook.com/share/${m[1]}/${m[2]}/`;
        if (/(^|\.)fb\.watch$/i.test(u.hostname)) {
          m = p.match(/^\/([\w-]+)/);
          return m ? `https://fb.watch/${m[1]}/` : '';
        }
        m = p.match(/^\/([^/]+)\/posts\/([\w-]+)/);
        if (m) return `https://www.facebook.com/${m[1]}/posts/${m[2]}`;
        return '';
      },
      // In the feed: the post's own link to its video
      feed: 'a[href*="/videos/"], a[href*="/reel/"], a[href*="/watch/?v="], a[href*="/watch?v="], a[href*="video.php"]',
      title: (t) => clean(t, /\s*\|\s*Facebook$/i),
      needsVideo: true,
    },
    {
      name: 'TikTok',
      host: /(^|\.)tiktok\.com$/i,
      link(u) {
        const m = u.pathname.match(/^\/@([^/]+)\/video\/(\d+)/);
        return m ? `https://www.tiktok.com/@${m[1]}/video/${m[2]}` : '';
      },
      feed: 'a[href*="/video/"]',
      title: (t) => clean(t, /\s*\|\s*TikTok$/i),
      needsVideo: true,
    },
    {
      name: 'X',
      host: /(^|\.)(x\.com|twitter\.com)$/i,
      link(u) {
        const m = u.pathname.match(/^\/(?:i\/web\/|([^/]+)\/)status(?:es)?\/(\d+)(?:\/(photo|analytics|likes|retweets|quotes|history))?/);
        if (!m || m[3]) return '';
        return m[1] && m[1] !== 'i' ? `https://x.com/${m[1]}/status/${m[2]}` : `https://x.com/i/status/${m[2]}`;
      },
      // the post's own link is the one holding its time ("2h", "May 14")
      feed: 'a[href*="/status/"]:has(time)',
      title: (t) => clean(t, /\s*\/\s*(X|Twitter)$/i),
      needsVideo: true,
    },
    {
      name: 'Twitch',
      host: /(^|\.)twitch\.tv$/i,
      link(u) {
        let m = u.pathname.match(/^\/videos\/(\d+)/);
        if (m) return `https://www.twitch.tv/videos/${m[1]}`;
        if (/^clips\.twitch\.tv$/i.test(u.hostname)) {
          m = u.pathname.match(/^\/([\w-]+)\/?$/);
          return m && m[1] !== 'embed' ? `https://clips.twitch.tv/${m[1]}` : '';
        }
        m = u.pathname.match(/^\/[^/]+\/clip\/([\w-]+)/);
        return m ? `https://clips.twitch.tv/${m[1]}` : '';
      },
      title: (t) => clean(t, /\s*-\s*Twitch$/i),
      needsVideo: true,
      // A live channel has no page link to give: its live stream stays on the list (and only it,
      // not the adverts played before it).
      keepCaught: (media) => /^https:\/\/usher\.ttvnw\.net\/api\/(v2\/)?channel\/hls\//i.test(media),
    },
    {
      name: 'Dailymotion',
      host: /(^|\.)dailymotion\.com$/i,
      link(u) {
        const m = u.pathname.match(/^\/video\/([a-z0-9]+)/i);
        return m && /^(www\.)?dailymotion\.com$/i.test(u.hostname) ? `https://www.dailymotion.com/video/${m[1]}` : '';
      },
      title: (t) => clean(t, /\s*-\s*(video\s+)?Dailymotion$/i),
      needsVideo: false, // its player sits in a frame of its own
    },
    {
      name: 'Vimeo',
      host: /^(www\.)?vimeo\.com$/i,
      link(u) {
        const m = u.pathname.match(/^\/(?:channels\/[^/]+\/|groups\/[^/]+\/videos\/|showcase\/\d+\/video\/|album\/\d+\/video\/)?(\d{5,})(?:\/|$)/);
        return m ? `https://vimeo.com/${m[1]}` : '';
      },
      title: (t) => clean(t, /\s+on\s+Vimeo$/i, /\s*\|\s*Videos? & Movies.*$/i),
      needsVideo: true,
      // Videos Vimeo serves without a page link (a showcase, a custom address) keep what was
      // caught, except locked (DRM) streams, which no downloader can save.
      keepCaught: (media) => !/\/drm\//i.test(media),
    },
    {
      name: 'SoundCloud',
      host: /^(www\.|m\.)?soundcloud\.com$/i,
      link(u) {
        const parts = u.pathname.split('/').filter(Boolean);
        if (parts.length < 2 || parts.length > 3) return '';
        if (SC_NOT_USER.has(parts[0].toLowerCase()) || SC_NOT_TRACK.has(parts[1].toLowerCase())) return '';
        if (parts.length === 3 && !/^s-[\w]+$/.test(parts[2])) return '';
        return `https://soundcloud.com/${parts.join('/')}`;
      },
      title: (t) => clean(t, /^Stream\s+/i, /\s*\|\s*Listen online.*$/i),
      needsVideo: false,
    },
    {
      name: 'Bandcamp',
      host: /(^|\.)bandcamp\.com$/i,
      link(u) {
        const m = u.pathname.match(/^\/track\/([\w-]+)/);
        return m ? `https://${u.hostname}/track/${m[1]}` : '';
      },
      title: (t) => clean(t),
      needsVideo: false,
      // An album page plays its tracks as whole files: those stay on the list.
      keepCaught: (media, tab) => !/\/track\//.test(tab.pathname),
    },
  ];

  function urlOf(href, base) {
    try {
      return new URL(href, base);
    } catch {
      return null;
    }
  }

  /** The site a host belongs to, or null. */
  function siteFor(hostname) {
    return SITES.find((s) => s.host.test(hostname || '')) || null;
  }

  /** { url, site } when the address is one video (or track) of one of these sites, else null. */
  function pageLink(href, base) {
    const u = urlOf(href, base);
    if (!u || !/^https?:$/.test(u.protocol)) return null;
    const site = siteFor(u.hostname);
    if (!site) return null;
    const url = site.link(u);
    return url ? { url, site } : null;
  }

  /** True when a file caught on a tab of one of these sites stays off the list. */
  function hidesCaught(tabUrl, mediaUrl) {
    const tab = urlOf(tabUrl);
    if (!tab) return false;
    const site = siteFor(tab.hostname);
    if (!site) return false;
    return !(site.keepCaught && site.keepCaught(mediaUrl || '', tab));
  }

  self.spoolVideoSites = { siteFor, pageLink, hidesCaught, names: SITES.map((s) => s.name) };
})();
