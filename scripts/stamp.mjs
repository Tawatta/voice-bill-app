// After a build: write the version and the files' fingerprints into public/sw.js, so every release reaches every device by itself
// (nobody has to remember to raise a version number) and half-released files are never kept.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const pub = new URL('../public/', import.meta.url);
const sha = f => createHash('sha256').update(readFileSync(new URL(f, pub))).digest('hex');
const html = readFileSync(new URL('index.html', pub), 'utf8');
const base = (html.match(/name="app-version" content="([^"]+)"/) || [])[1] || 'shop';
const hash = { './': sha('index.html'), 'app.js': sha('app.js') };
const rest = readFileSync(new URL('sw.js', pub), 'utf8');
const logic = rest.replace(/^const (V|HASH) = .*$/gm, '');
const v = base + '-' + createHash('sha256').update(JSON.stringify(hash) + sha('manifest.webmanifest') + logic).digest('hex').slice(0, 8);
writeFileSync(new URL('sw.js', pub), rest.replace(/^const V = .*$/m, `const V = '${v}';`).replace(/^const HASH = .*$/m, `const HASH = ${JSON.stringify(hash)};`));
console.log('version', v);
