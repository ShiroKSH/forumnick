export const DAY = 86_400_000;
export const HISTORY_BASE = 'https://raw.githubusercontent.com/FREYM1337/forumnick/main/avg_price/';
const HISTORY_FILE = /^info_users_(buy|sell)_([a-z-]+)\.json$/;
const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
const collator = new Intl.Collator('ru');

export function listServers(files) {
  const parsed = files.map(file => HISTORY_FILE.exec(file)).filter(Boolean);
  const sells = new Set(parsed.filter(match => match[1] === 'sell').map(match => match[2]));
  return parsed.filter(match => match[1] === 'buy' && sells.has(match[2]))
    .map(match => match[2]).sort();
}

export function readSnapshot(bytes) {
  let records;
  try {
    records = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    records = JSON.parse(new TextDecoder('windows-1251').decode(bytes));
  }
  if (!records || typeof records !== 'object' || Array.isArray(records)) throw new Error('Неверный формат истории цен');
  return records;
}

export async function fetchSnapshot(file) {
  const response = await fetch(HISTORY_BASE + file, {
    signal: AbortSignal.timeout(6000),
    redirect: 'error',
  });
  if (!response.ok || !response.body) throw new Error('История цен недоступна');
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > MAX_SNAPSHOT_BYTES) throw new Error('Слишком большой файл истории');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

export function searchItems(history, query) {
  const normalize = value => value.toLocaleLowerCase('ru').replaceAll('ё', 'е');
  const needle = normalize(query.trim());
  const names = new Set([...Object.keys(history.buy.records), ...Object.keys(history.sell.records)]);
  const matches = [...names].map(name => ({ name, index: normalize(name).indexOf(needle) }))
    .filter(match => match.index >= 0);
  matches.sort((a, b) => a.index - b.index || collator.compare(a.name, b.name));
  return { items: matches.slice(0, 40).map(match => match.name), total: matches.length };
}

export function summarize(record, now = Date.now()) {
  const today = Math.floor(now / DAY) * DAY;
  const byDay = new Map();
  for (const row of Array.isArray(record?.list) ? record.list : []) {
    if (!Array.isArray(row) || !/^\d{4}-\d{2}-\d{2}$/.test(row[0])) continue;
    const date = Date.parse(row[0]);
    if (!Number.isFinite(date) || date > today || new Date(date).toISOString().slice(0, 10) !== row[0]) continue;
    if (!Number.isSafeInteger(row[4]) || row[4] <= 0 || byDay.has(date)) continue;
    byDay.set(date, { date: row[0], price: row[4] });
  }
  const dates = [...byDay.keys()].sort((a, b) => b - a);
  const latest = dates[0];
  if (latest === undefined) return null;

  const ageDays = (today - latest) / DAY;
  const recent = dates.filter(date => (latest - date) / DAY < 14).map(date => byDay.get(date));
  const prices = recent.map(row => row.price).sort((a, b) => a - b);
  const median = Math.round((prices[Math.floor((prices.length - 1) / 2)] + prices[Math.floor(prices.length / 2)]) / 2);
  return {
    date: byDay.get(latest).date,
    price: byDay.get(latest).price,
    ageDays,
    freshness: ageDays <= 7 ? 'fresh' : ageDays <= 30 ? 'old' : 'stale',
    median,
    days: recent.length,
    chart: dates.slice(0, 60).reverse().map(date => byDay.get(date)),
  };
}

export function marketReport(history, server, name, now) {
  const report = { server, name, sources: {} };
  for (const side of ['buy', 'sell']) {
    const { records, origin } = history[side];
    report[side] = Object.hasOwn(records, name) ? summarize(records[name], now) : null;
    report.sources[side] = { origin, url: HISTORY_BASE + `info_users_${side}_${server}.json` };
  }
  return report;
}

export function compareOffer(summary, offer) {
  if (!summary || summary.freshness !== 'fresh' || summary.days < 3 || !Number.isSafeInteger(offer) || offer <= 0) return null;
  return Math.round((offer / summary.median - 1) * 100);
}
