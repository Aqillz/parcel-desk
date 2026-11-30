import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import worker, { prune } from '../src/worker.js';
import { openDatabase, localRateLimiter } from './sqlite.js';

if (existsSync('.env')) process.loadEnvFile();
mkdirSync('.local', { recursive: true });
const { binding: DB } = openDatabase('.local/parceldesk.sqlite');
const env = {
  DB, OPERATOR_KEY: process.env.OPERATOR_KEY,
  TRAFFIC: localRateLimiter(120), ENTRY: localRateLimiter(8)
};
await prune(DB);
setInterval(() => prune(DB).catch(() => console.error('Could not prune local demo sessions.')), 15 * 60000).unref();

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/favicon.png', ['favicon.png', 'image/png']]
]);
const assets = new URL('../public/', import.meta.url);
const headers = Object.fromEntries(readFileSync(new URL('_headers', assets), 'utf8')
  .split(/\r?\n/).filter(line => line.startsWith('  ')).map(line => {
    const [name, ...value] = line.trim().split(':');
    return [name, value.join(':').trim()];
  }));
const port = Number(process.env.PARCEL_DESK_PORT ?? 4173);
const origin = `http://127.0.0.1:${port}`;

createServer(async (incoming, outgoing) => {
  try {
    if (incoming.headers.host !== `127.0.0.1:${port}`) {
      outgoing.writeHead(403).end('Use the local ParcelDesk address.');
      return;
    }
    const url = new URL(incoming.url, origin);
    if (url.origin !== origin) {
      outgoing.writeHead(400).end('Invalid request target.');
      return;
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const options = { method: incoming.method, headers: new Headers(incoming.headers) };
      options.headers.delete('CF-Connecting-IP');
      if (!['GET', 'HEAD'].includes(incoming.method)) {
        options.body = Readable.toWeb(incoming);
        options.duplex = 'half';
      }
      const response = await worker.fetch(new Request(url, options), env);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    const file = files.get(url.pathname);
    if (!file) {
      outgoing.writeHead(404, headers).end('Page not found.');
      return;
    }
    if (!['GET', 'HEAD'].includes(incoming.method)) {
      outgoing.writeHead(405, { ...headers, Allow: 'GET, HEAD' }).end();
      return;
    }
    outgoing.writeHead(200, { ...headers, 'Content-Type': file[1], 'Cache-Control': 'no-store' });
    outgoing.end(incoming.method === 'HEAD' ? undefined : readFileSync(new URL(file[0], assets)));
  } catch (error) {
    console.error('Local ParcelDesk request failed.', error.code ?? error.name);
    if (!outgoing.headersSent) outgoing.writeHead(500);
    outgoing.end();
  }
}).listen(port, '127.0.0.1', () => console.log(`ParcelDesk is running at ${origin}`));
