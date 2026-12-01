import { createServer } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPrompt } from './src/features/advice/prompt.mjs';
import { fetchSnapshot, listServers, marketReport, readSnapshot, searchItems } from './src/entities/price/history.mjs';

const address = '127.0.0.1:38740';
const snapshots = new URL('../avg_price/', import.meta.url);
const servers = await readdir(snapshots).then(listServers);
const cache = new Map();
const staticFiles = new Map([
  ['/', ['index.html', 'text/html']],
  ['/src/app.mjs', ['src/app.mjs', 'text/javascript']],
  ['/src/pages/market/market.mjs', ['src/pages/market/market.mjs', 'text/javascript']],
  ['/src/shared/style.css', ['src/shared/style.css', 'text/css']],
  ['/src/entities/price/history.mjs', ['src/entities/price/history.mjs', 'text/javascript']],
  ['/src/features/advice/prompt.mjs', ['src/features/advice/prompt.mjs', 'text/javascript']],
]);
let generating = false;

async function loadHistory(server) {
  const cached = cache.get(server);
  if (cached?.until > Date.now()) return cached.request;
  for (const [key, entry] of cache) {
    if (entry.until <= Date.now()) cache.delete(key);
  }
  if (cache.size >= 6) cache.delete(cache.keys().next().value);
  const request = Promise.all(['buy', 'sell'].map(async side => {
    const file = `info_users_${side}_${server}.json`;
    try {
      return [side, { records: readSnapshot(await fetchSnapshot(file)), origin: 'upstream' }];
    } catch {
      return [side, { records: readSnapshot(await readFile(new URL(file, snapshots))), origin: 'bundled' }];
    }
  })).then(Object.fromEntries);
  cache.set(server, { request, until: Date.now() + 5 * 60_000 });
  return request;
}

function generateAdvice(prompt) {
  const bridge = fileURLToPath(new URL('./src/features/advice/subscription.py', import.meta.url));
  return new Promise((resolve, reject) => {
    const child = execFile('python', ['-I', bridge], { windowsHide: true, timeout: 115_000, maxBuffer: 64_000 },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          resolve(JSON.parse(stdout));
        } catch (parseError) {
          reject(parseError);
        }
      });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt, 'utf8');
  });
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function marketInput(values) {
  const { server, name, side, offer } = values;
  return servers.includes(server) && typeof name === 'string' && name.trim()
    && name.length <= 240 && ['sell', 'buy'].includes(side)
    && (offer === null || (Number.isSafeInteger(offer) && offer > 0));
}

async function readAdviceRequest(request) {
  if (request.headers['content-type'] !== 'application/json') throw new Error('Ожидался JSON');
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 4096) throw new Error('Слишком большой запрос');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function advise(request, response) {
  if (request.headers.origin !== `http://${address}`) return json(response, 403, { error: 'Доступ только из панели' });
  if (generating) return json(response, 429, { error: 'Модель уже отвечает на запрос' });
  generating = true;
  try {
    const input = await readAdviceRequest(request).catch(() => null);
    if (!input || !marketInput(input)) {
      return json(response, 400, { error: 'Проверьте предмет, сервер и цену' });
    }
    const report = marketReport(await loadHistory(input.server), input.server, input.name);
    if (!report.buy && !report.sell) return json(response, 404, { error: 'Записей по предмету нет' });
    const reply = await generateAdvice(buildPrompt(report, input.side, input.offer));
    return json(response, reply.error ? 422 : 200, reply);
  } catch {
    return json(response, 502, { error: 'Не удалось запустить помощник. Проверьте Python 3.11+ и команду codex.' });
  } finally {
    generating = false;
  }
}

const server = createServer({ requestTimeout: 15_000 }, async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  if (request.headers.host !== address) return json(response, 403, { error: 'Используйте локальный адрес панели' });
  try {
    const url = new URL(request.url, `http://${address}`);
    if (request.method === 'POST' && url.pathname === '/api/advice') return await advise(request, response);
    if (request.method !== 'GET') return json(response, 405, { error: 'Метод недоступен' });
    if (staticFiles.has(url.pathname)) {
      const [file, type] = staticFiles.get(url.pathname);
      const body = await readFile(new URL(file, import.meta.url));
      response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
      return response.end(body);
    }
    if (url.pathname === '/api/servers') return json(response, 200, servers);
    const server = url.searchParams.get('server');
    if (servers.includes(server)) {
      if (url.pathname === '/api/items') {
        const query = (url.searchParams.get('q') ?? '').slice(0, 240);
        return json(response, 200, searchItems(await loadHistory(server), query));
      }
      if (url.pathname === '/api/history') {
        const name = url.searchParams.get('name');
        if (typeof name !== 'string' || !name.trim() || name.length > 240) return json(response, 400, { error: 'Выберите предмет' });
        return json(response, 200, marketReport(await loadHistory(server), server, name));
      }
    }
    return json(response, 404, { error: 'Страница или сервер недоступны' });
  } catch (error) {
    console.error(error.message);
    if (!response.headersSent) json(response, 500, { error: 'Не удалось прочитать историю цен' });
  }
});

server.listen(38740, '127.0.0.1', () => console.log(`ArzMarket http://${address}`));
