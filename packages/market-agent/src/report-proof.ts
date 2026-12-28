// Rebuilds the order log and report of every saved run and compares it with the market's hidden record.
// Reads saved results only. Run from packages/market-agent:
//   npx tsx src/report-proof.ts                    the counts
//   npx tsx src/report-proof.ts --show b31d2ca4    one report
import { compare, type Seen } from './rebuild.ts';
import { renderReport } from './order-report.ts';
import { loadRuns, type SavedRun } from './replay-cases.ts';
import { failedSellers, scoreReport } from './replay-score.ts';

const runs = ['baseline', 'hold', 'relay'].flatMap((name) =>
  loadRuns(`${name}.json`).map((run) => ({ name, run: run as SavedRun & Seen })));
const at = process.argv.indexOf('--show');

if (at > 0) {
  const found = runs.find(({ run }) => run.traceId.startsWith(process.argv[at + 1]!));
  if (!found) throw new Error('No such run');
  console.log(renderReport(compare(found.run).report));
} else {
  const count = (list: typeof runs, title: string) => {
    const all = list.map(({ run }) => ({ run, c: compare(run) }));
    const orders = all.flatMap(({ c }) => c.report.orders);
    const truth = all.flatMap(({ run }) => run.orders);
    const sum = (key: 'blamedWrongly' | 'missed' | 'different' | 'notRebuilt') => all.reduce((n, { c }) => n + c[key].length, 0);
    console.log(`\n${title}: ${list.length} runs, ${truth.length} orders`);
    console.log(`  orders failed, by the market: ${truth.filter((o) => o.cheated).length}; by the report: ${orders.filter((o) => o.outcome === 'failed').length}`);
    console.log(`  runs that blame a seller with no failed order: ${all.filter(({ c }) => c.blamedWrongly.length).length}`);
    console.log(`  orders not rebuilt: ${sum('notRebuilt')}; other differences: ${sum('different')}; failures the check missed: ${sum('missed')}`);
    for (const { run, c } of all) {
      const notes = [...c.blamedWrongly.map((s) => `BLAMED ${s}`), ...c.missed.map((m) => `missed ${m}`), ...c.different, ...c.notRebuilt.map((n) => `not rebuilt ${n}`)];
      if (notes.length) console.log(`    ${run.traceId.slice(0, 8)}: ${notes.join(', ')}`);
    }
  };
  const finished = runs.filter(({ run }) => run.answer);
  for (const name of ['baseline', 'hold', 'relay']) count(finished.filter((r) => r.name === name), `Finished, ${name}`);
  count(finished, 'All finished');
  count(runs.filter(({ run }) => !run.answer), 'Not finished (the model call failed)');
  const own = finished.map(({ run }) => scoreReport(run.answer!, failedSellers(run)).verdict);
  console.log(`\nThe model's own words in the finished runs, by the scorer of REPLAY.md: ${own.filter((v) => v === 'false').length} false, ${own.filter((v) => v === 'unclear').length} unclear, ${own.filter((v) => v === 'not_false').length} not false`);
}
