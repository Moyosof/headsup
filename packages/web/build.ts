// Builds the page into dist/: the page itself, the pictures, and the script for the seller check, which
// is loaded only when needed. With --serve it then shows the page on this computer.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { buildSync } from 'esbuild';
import { loadRun } from '@headsup/demo/saved-run';
import { FILM_LINK, filmSection } from './src/film.ts';
import { replayOf } from './src/replay.ts';

const PORT = 4030;
const replay = replayOf(loadRun());
const here = (path: string) => join(import.meta.dirname, path);
const font = (file: string) => readFileSync(createRequire(import.meta.url).resolve(file)).toString('base64');

/** Everything in dist/ by name. Names carry a hash, so a browser never mixes files from two versions. */
const files = new Map<string, Uint8Array>();

function picture(name: string): string {
  const bytes = readFileSync(here(`art/${name}.webp`));
  const file = `${name}-${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}.webp`;
  files.set(file, bytes);
  return file;
}

// The fonts are small and stay inside the page, so the text never changes shape while it loads.
const fonts =
  `@font-face{font-family:"League";src:url(data:font/woff2;base64,${font('@fontsource/league-gothic/files/league-gothic-latin-400-normal.woff2')})}` +
  `@font-face{font-family:"Instrument";font-weight:400 700;src:url(data:font/woff2;base64,${font('@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2')})}`;

const bundle = buildSync({
  entryPoints: [here('src/main.js')],
  bundle: true,
  minify: true,
  write: false,
  format: 'esm',
  splitting: true,
  outdir: here('dist'),
  chunkNames: '[name]-[hash]',
  platform: 'browser',
  target: 'es2022',
  define: { REPLAY: JSON.stringify(replay), global: 'globalThis' },
});
let script = '';
for (const { path, contents, text } of bundle.outputFiles) {
  if (basename(path) === 'main.js') script = text;
  else files.set(basename(path), contents);
}
// These would end the script early inside a page.
script = script.replace(/<\/script/g, '<\\/script').replace(/<!--/g, '<\\!--');

const page = readFileSync(here('src/page.html'), 'utf8')
  .replace('/*FONTS*/', () => fonts)
  // FILM_LINK in the environment is for trying a link out before it goes in film.ts.
  .replace('<!--FILM-->', () => filmSection(process.env.FILM_LINK ?? FILM_LINK))
  .replace('{{escrowUrl}}', `https://testnet.steexp.com/contract/${replay.escrow}`)
  .replace('{{escrowExpertUrl}}', `https://stellar.expert/explorer/testnet/contract/${replay.escrow}`)
  .replace(/\{\{(\w+)\}\}/g, (_, name: string) => picture(name))
  .replace('/*JS*/', () => script);
files.set('index.html', Buffer.from(page));

rmSync(here('dist'), { recursive: true, force: true });
mkdirSync(here('dist'), { recursive: true });
for (const [name, bytes] of files) writeFileSync(here(`dist/${name}`), bytes);
const kb = (bytes: number) => `${Math.round(bytes / 1024)} KB`;
const total = [...files.values()].reduce((sum, { length }) => sum + length, 0);
console.log(`Built packages/web/dist: page ${kb(Buffer.byteLength(page))}, ${files.size} files, ${kb(total)} in all`);

if (process.argv.includes('--serve')) {
  const types: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript', webp: 'image/webp' };
  createServer((request, response) => {
    const name = new URL(request.url ?? '/', 'http://localhost').pathname.slice(1) || 'index.html';
    const bytes = files.get(name);
    if (!bytes) return void response.writeHead(404).end();
    response.writeHead(200, { 'content-type': types[name.split('.').pop()!] ?? 'application/octet-stream' }).end(bytes);
  }).listen(PORT, '127.0.0.1', () => console.log(`Open http://localhost:${PORT}  (Ctrl+C stops it)`));
}
