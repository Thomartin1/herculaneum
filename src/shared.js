// What the server's templates and the browser bundle (app/) both need, kept in one place so neither side drifts from the other.
export const THEMES = ['auto', 'fresco-light', 'fresco-dark', 'minimal'];
export const THEME_NAMES = { auto: 'Automatic', 'fresco-light': 'Fresco light', 'fresco-dark': 'Fresco dark', minimal: 'Minimal' };
// What the frame shows in place of the browser's blocked page when a document tries to open another one.
/** What the viewer and the read-only link page say when the runner has stopped a document's script for running longer than its one-second turn. */
export const STOPPED_NOTE = 'A script in this document ran for over a second or used too much memory and was stopped. The rest of the page still shows.';
export const NOTICE = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><body style="font:15px/1.5 system-ui,sans-serif;margin:0;padding:24px;color:#444;background:#fff"><p><b>Herculaneum stopped this document from opening another page.</b></p><p>Documents shown here cannot send anything outside or show an outside page.</p>';

/** A date as people read it, in UTC so that the server's page and the browser's agree: 27 January 2027. */
export const dayText = (ms) => { const d = new Date(ms); return `${d.getUTCDate()} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
