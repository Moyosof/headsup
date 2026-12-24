import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

// Read-only viewer for saved runs. It never calls the model or Sentry.
const PORT = Number(process.env.DEMO_PORT ?? 4173);
const PAGE = new URL('./index.html', import.meta.url);
const RESULTS = new URL('../results/baseline.json', import.meta.url);

const routes: Record<string, { file: URL; type: string }> = {
  '/': { file: PAGE, type: 'text/html; charset=utf-8' },
  '/api/runs': { file: RESULTS, type: 'application/json' },
};

createServer(async (request, response) => {
  const route = routes[request.url ?? ''];
  if (!route) {
    response.writeHead(404).end('Not found');
    return;
  }
  try {
    const body = await readFile(route.file);
    response.writeHead(200, { 'content-type': route.type, 'cache-control': 'no-store' }).end(body);
  } catch {
    response.writeHead(500).end('Could not read the file');
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Demo: http://localhost:${PORT}`));
