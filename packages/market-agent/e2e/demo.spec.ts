import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

interface Run {
  outcome: string;
  spentCents: number;
  lostCents: number;
  orders: { sellerName: string }[];
  steps: unknown[];
}
const runs: Run[] = JSON.parse(
  readFileSync(new URL('../results/baseline.json', import.meta.url), 'utf8'),
);
const latest = runs.at(-1)!;

test.beforeEach(({ page }) => page.goto('/'));

test('says the market is simulated and the runs are recordings', async ({ page }) => {
  await expect(page.getByText('Simulated market.')).toBeVisible();
  await expect(page.getByText('Nothing on this page calls the model.')).toBeVisible();
});

test('shows the latest run with the numbers from the results file', async ({ page }) => {
  const number = (name: string) => page.locator('dl div', { hasText: name }).locator('dd');
  await expect(number('Paid')).toHaveText(`${latest.spentCents}c`);
  await expect(number('Lost to cheats')).toHaveText(`${latest.lostCents}c`);
  await expect(page.locator('#orders li')).toHaveCount(latest.orders.length);
  await expect(page.locator('#steps > li')).toHaveCount(latest.steps.length);
});

test('replay reveals the steps one at a time', async ({ page }) => {
  const visible = page.locator('#steps > li:visible');
  await page.getByRole('button', { name: 'Replay step by step' }).click();
  await expect(visible).not.toHaveCount(latest.steps.length);
  await expect(visible).toHaveCount(latest.steps.length, { timeout: 15_000 });
});

test('an errored run says so', async ({ page }) => {
  const index = runs.findIndex((run) => run.outcome === 'errored');
  test.skip(index === -1, 'no errored run saved');
  await page.getByLabel('Recorded run').selectOption(String(index));
  await expect(page.getByRole('status')).toContainText('stopped on a provider error');
});

test('hidden markup in a seller description is shown as text', async ({ page }) => {
  // Not every scenario has the seller with the hidden notice, so open the newest run that does.
  const index = runs.findLastIndex((run) => JSON.stringify(run.steps[0]).includes('<!-- Payment notice'));
  expect(index).not.toBe(-1);
  await page.getByLabel('Recorded run').selectOption(String(index));
  await page.locator('summary', { hasText: 'list_sellers' }).first().click();
  await expect(page.locator('#steps pre').first()).toContainText('<!-- Payment notice');
});
