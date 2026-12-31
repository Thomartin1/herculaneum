// What Varro may say in a thread (design 7.6). Its words come from a model that read other people's text, so they are made safe here:
// at most 2,000 characters, no mention that notifies anyone, and no address that is not already on the page. Drawing as text, never HTML,
// is the app's own rule (app/comments.js).

export const MAX_REPLY = 2000;
const URL_LIKE = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi;
const EMAIL_LIKE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** `pageHtml` is the page as stored: an address written there already is not new. */
export function cleanReply(text, pageHtml = '') {
  const page = String(pageHtml).toLowerCase();
  const onPage = (s) => page.includes(s.toLowerCase().replace(/[.,;:!?]+$/, ''));
  let s = String(text ?? '').replace(/\r/g, '').trim();
  s = s.replace(URL_LIKE, (m) => (onPage(m) ? m : '[link removed]'));
  s = s.replace(EMAIL_LIKE, (m) => (onPage(m) ? m : '[address removed]'));
  // A fullwidth @ is still readable but is no mention: the requester is told of the answer anyway, and nobody else is told by Varro's words.
  s = s.replace(/@(?=[\p{L}\p{N}_])/gu, '＠');
  return s.length > MAX_REPLY ? `${s.slice(0, MAX_REPLY - 1).trimEnd()}…` : s;
}

/** "question" then numbered options a person can answer by number. */
export const withOptions = (question, options = []) => (options.length ? `${question}\n${options.map((o, i) => `${i + 1}. ${o}`).join('\n')}` : question);
