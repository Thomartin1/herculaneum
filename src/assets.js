// Embedded files (data: URIs) are most of a heavy page, and the same ones come back in every version. The store keeps
// each once, under its hash, and leaves a short reference in its place in whatever text it saves (page, revision,
// snapshot, proposal). Reading puts them back byte for byte, so nothing above the store knows about it.
// A reference carries a random marker kept in the database, so that text typed by a user can never be mistaken for one.
import { createHash, randomBytes } from 'node:crypto';

/** Smaller ones are not worth a lookup. */
const URI = /data:[a-z0-9.+-]{1,40}\/[a-z0-9.+-]{1,80};base64,[A-Za-z0-9+/]{2048,}={0,2}/gi;
const hashOf = (s) => createHash('sha256').update(s).digest('hex');

export class Assets {
  constructor(store) {
    this.store = store;
    const marker = store.getSetting('asset.marker') ?? store.initSetting('asset.marker', randomBytes(16).toString('base64url'));
    this.head = `~asset:${marker}:`;
    this.ref = new RegExp(`${this.head}([0-9a-f]{64})~`, 'g');
  }

  /** The text to save for a document, with its embedded files stored beside it. */
  strip(docId, text) {
    if (!text.includes(';base64,')) return text;
    return text.replace(URI, (uri) => {
      const comma = uri.indexOf(',') + 1;
      const data = Buffer.from(uri.slice(comma), 'base64');
      if (data.toString('base64') !== uri.slice(comma)) return uri; // not written the usual way: leave it, exactness first
      const hash = hashOf(uri);
      this.store.putAsset(docId, hash, uri.slice(0, comma), data);
      return `${this.head}${hash}~`;
    });
  }

  restore(text) {
    if (!text.includes(this.head)) return text;
    const seen = new Map(); // one page often repeats a file
    return text.replace(this.ref, (_, hash) => {
      if (!seen.has(hash)) {
        const a = this.store.getAsset(hash);
        if (!a) throw new Error(`an embedded file is missing from the database (${hash})`);
        seen.set(hash, a.prefix + Buffer.from(a.data).toString('base64'));
      }
      return seen.get(hash);
    });
  }

  /** What saving these texts would add to a document's storage, without saving them. */
  cost(docId, texts) {
    let bytes = 0; const counted = new Set();
    for (const text of texts) {
      bytes += Buffer.byteLength(text);
      if (!text.includes(';base64,')) continue;
      for (const [uri] of text.matchAll(URI)) {
        bytes -= uri.length;
        const hash = hashOf(uri);
        if (!counted.has(hash) && !this.store.hasAsset(docId, hash)) bytes += Math.floor((uri.length - uri.indexOf(',') - 1) * 0.75);
        counted.add(hash);
      }
    }
    return bytes;
  }
}
