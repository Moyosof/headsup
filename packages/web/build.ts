// Builds the page into one file, dist/index.html. With --serve it then shows it on this computer.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { loadRun } from '@headsup/demo/saved-run';
import { replayOf } from './src/replay.ts';

const PORT = 4030;
const replay = replayOf(loadRun());
const here = (path: string) => join(import.meta.dirname, path);
const base64 = (path: string) => readFileSync(path).toString('base64');
const font = (file: string) => base64(createRequire(import.meta.url).resolve(file));

const fonts =
  `@font-face{font-family:"League";src:url(data:font/woff2;base64,${font('@fontsource/league-gothic/files/league-gothic-latin-400-normal.woff2')})}` +
  `@font-face{font-family:"Instrument";font-weight:400 700;src:url(data:font/woff2;base64,${font('@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2')})}`;

const bundle = buildSync({
  entryPoints: [here('src/main.js')],
  bundle: true,
  minify: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  define: { REPLAY: JSON.stringify(replay), global: 'globalThis' },
});
// These would end the script early inside a page.
const script = bundle.outputFiles[0]!.text.replace(/<\/script/g, '<\\/script').replace(/<!--/g, '<\\!--');

const page = readFileSync(here('src/page.html'), 'utf8')
  .replace('/*FONTS*/', () => fonts)
  .replace('{{escrowUrl}}', `https://stellar.expert/explorer/testnet/contract/${replay.escrow}`)
  .replace(/\{\{(\w+)\}\}/g, (_, name: string) => `data:image/jpeg;base64,${base64(here(`art/${name}.jpg`))}`)
  .replace('/*JS*/', () => script);
mkdirSync(here('dist'), { recursive: true });
writeFileSync(here('dist/index.html'), page);
console.log(`Built packages/web/dist/index.html, ${(page.length / 1e6).toFixed(2)} MB (script ${(script.length / 1e6).toFixed(2)} MB)`);

if (process.argv.includes('--serve')) {
  createServer((_, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page);
  }).listen(PORT, '127.0.0.1', () => console.log(`Open http://localhost:${PORT}  (Ctrl+C stops it)`));
}
