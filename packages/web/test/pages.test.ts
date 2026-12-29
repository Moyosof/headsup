import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { FILM_LINK, filmId, filmSection } from '../src/film.ts';

const web = join(import.meta.dirname, '..');

// GitHub Pages serves the page from /headsup/, so a link that starts with "/" would point outside it.
test('the built page works from a subfolder: every link is in the page, a file next to it, or a full https address', () => {
  execFileSync(process.execPath, ['--import', 'tsx', 'build.ts'], { cwd: web });
  const files = readdirSync(join(web, 'dist'));

  const page = readFileSync(join(web, 'dist/index.html'), 'utf8');
  const markup = page.replace(/<script\b[^>]*>[\s\S]*<\/script>/, '');
  const links = [
    ...[...markup.matchAll(/\s(?:href|src|action)="([^"]*)"/g)].map((m) => m[1]!),
    ...[...markup.matchAll(/url\(([^)]*)\)/g)].map((m) => m[1]!),
  ];
  assert.ok(links.length > 10, 'found the links to check');
  for (const link of links) assert.ok(/^(#|data:|https:\/\/)/.test(link) || files.includes(link), `not safe in a subfolder: ${link.slice(0, 80)}`);
  for (const id of links.filter((link) => link.startsWith('#'))) assert.ok(markup.includes(`id="${id.slice(1)}"`), `${id} goes nowhere`);
  const { escrow } = JSON.parse(readFileSync(join(web, '../../deployments/testnet.json'), 'utf8')) as { escrow: { id: string } };
  const contract = markup.match(/<a href="([^"]*)"[^>]*>See the contract on Stellar<\/a>/)?.[1];
  assert.equal(contract, `https://testnet.steexp.com/contract/${escrow.id}`, 'the contract link opens the deployed escrow');
  const expert = markup.match(/<a class="also" href="([^"]*)"[^>]*>\(also on StellarExpert\)<\/a>/)?.[1];
  assert.equal(expert, `https://stellar.expert/explorer/testnet/contract/${escrow.id}`, 'the second link opens the same escrow');
  assert.ok(!page.includes('{{') && !page.includes('/*JS*/') && !page.includes('/*FONTS*/'), 'every placeholder was filled in');

  // What makes the page quick: pictures and the seller check's big script are not in the page itself.
  assert.ok(page.length < 150_000, `the page is ${page.length} characters`);
  assert.ok(!page.includes('data:image'), 'no picture is inside the page');
  for (const art of ['a1', 'a2', 'a3', 'a4', 'a5']) assert.match(markup, new RegExp(`data-art="${art}" loading="lazy"`));
  assert.ok(files.some((file) => /^check-\w+\.js$/.test(file)), 'the seller check is a separate script');
  assert.equal(markup.includes('id="film"'), FILM_LINK !== '', 'the film shows only once it has a link');
});

test('the film has no place on the page without a link, and names no YouTube address with one', () => {
  assert.equal(filmSection(''), '');
  for (const link of ['https://youtu.be/LTkZ_Kgg0Ec', 'https://www.youtube.com/watch?v=LTkZ_Kgg0Ec&t=3', 'https://youtube.com/shorts/LTkZ_Kgg0Ec']) {
    assert.equal(filmId(link), 'LTkZ_Kgg0Ec');
  }
  assert.match(filmSection('https://youtu.be/LTkZ_Kgg0Ec'), /data-film="LTkZ_Kgg0Ec"/);
  assert.doesNotMatch(filmSection('https://youtu.be/LTkZ_Kgg0Ec'), /<iframe|https?:/, 'nothing loads before the click');
  for (const bad of ['https://example.com/watch?v=LTkZ_Kgg0Ec', 'https://youtu.be/"><script>']) assert.throws(() => filmId(bad));
});
