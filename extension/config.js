// Build switch. The GitHub download keeps this false. The store package sets it to true, which
// leaves out YouTube: the Chrome Web Store doesn't allow extensions that save YouTube videos.
// (Spool for Windows still downloads them when you paste a link into the app.)
self.SPOOL_STORE_BUILD = false;
