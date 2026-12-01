// Which system the app runs on, read from the webview's user agent (WebView2 says "Windows",
// WKWebView says "Macintosh", WebKitGTK says "Linux").
const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;

/** macOS: the system's traffic-light buttons sit over Spool's title bar, so Spool hides its own. */
export const isMac = /Macintosh|Mac OS X/.test(ua);
export const isWindows = /Windows/.test(ua);

/** "Start Spool with Windows" on Windows; "when you sign in" elsewhere. */
export const startAtLogin = isWindows ? 'with Windows' : 'when you sign in';
