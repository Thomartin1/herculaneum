// security.txt (RFC 9116), built on each request so that Expires is always ahead of the clock and nobody has to renew the file.
const DAYS = 90; // RFC 9116 asks for less than a year; a short span means a stale copy somewhere stops being trusted soon

/** A security contact is a mailto: or https: address, which is what RFC 9116 allows for Contact besides tel:. */
export function securityContact(value) {
  if (!value) return '';
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/[^\s]+)$/i.test(value)) throw new Error('HERC_SECURITY_CONTACT must be a mailto: or https: address');
  return value;
}

export function securityTxt({ contact, url, now = new Date() }) {
  const expires = new Date(now.getTime() + DAYS * 86400e3).toISOString().replace(/\.\d+Z$/, 'Z');
  return `Contact: ${contact}\nExpires: ${expires}\nPreferred-Languages: en, fr\nCanonical: ${url}/.well-known/security.txt\n`;
}
