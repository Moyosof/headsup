import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const web = join(import.meta.dirname, '..');

// GitHub Pages serves the page from /headsup/, so a link that starts with "/" would point outside it.
test('the built page works from a subfolder: every link is inside the page or a full https address', () => {
  execFileSync(process.execPath, ['--import', 'tsx', 'build.ts'], { cwd: web });
  assert.deepEqual(readdirSync(join(web, 'dist')), ['index.html'], 'the page is one file and needs nothing next to it');

  const page = readFileSync(join(web, 'dist/index.html'), 'utf8');
  const markup = page.replace(/<script>[\s\S]*<\/script>/, '');
  const links = [
    ...[...markup.matchAll(/\s(?:href|src|action)="([^"]*)"/g)].map((m) => m[1]!),
    ...[...markup.matchAll(/url\(([^)]*)\)/g)].map((m) => m[1]!),
  ];
  assert.ok(links.length > 10, 'found the links to check');
  for (const link of links) assert.match(link, /^(#|data:|https:\/\/)/, `not safe in a subfolder: ${link.slice(0, 80)}`);
  for (const id of links.filter((link) => link.startsWith('#'))) assert.ok(markup.includes(`id="${id.slice(1)}"`), `${id} goes nowhere`);
  const { escrow } = JSON.parse(readFileSync(join(web, '../../deployments/testnet.json'), 'utf8')) as { escrow: { id: string } };
  const contract = markup.match(/<a href="([^"]*)"[^>]*>See the contract on Stellar<\/a>/)?.[1];
  assert.equal(contract, `https://stellar.expert/explorer/testnet/contract/${escrow.id}`, 'the contract link opens the deployed escrow');
  assert.ok(!page.includes('{{') && !page.includes('/*JS*/') && !page.includes('/*FONTS*/'), 'every placeholder was filled in');
});
