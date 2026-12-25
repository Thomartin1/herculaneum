// Starting points: every templates/*.html file, titled by its <title>. "2-weekly-update.html" has the id "weekly-update".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates');
const ents = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };

export function loadTemplates(dir = DIR) {
  let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.html')).sort(); } catch { return []; }
  return files.map((f) => {
    const html = fs.readFileSync(path.join(dir, f), 'utf8');
    const id = f.replace(/^\d+-/, '').replace(/\.html$/, '');
    const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1].trim().replace(/&(amp|lt|gt|quot|#39);/g, (m) => ents[m]) || id;
    return { id, title, html };
  });
}
