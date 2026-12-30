// The display switch's one choice per browser, for every document: the cookie herc_look, which the server reads in the pages and in the frame's request.
// 'light' and 'dark' are the only values; null (As made) removes the cookie.
export const LOOKS = [[null, 'As made'], ['light', 'Light'], ['dark', 'Dark']];
export const lookCookie = () => (typeof document === 'undefined' ? null : /(?:^|;\s*)herc_look=(light|dark)(?:;|$)/.exec(document.cookie)?.[1] ?? null);
export function saveLook(v) {
  document.cookie = `herc_look=${v || ''}; Path=/; Max-Age=${v ? 31536000 : 0}; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
}
