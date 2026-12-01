import assert from 'node:assert/strict';
import test from 'node:test';
import { compareOffer, listServers, readSnapshot, searchItems, summarize } from './history.mjs';

const now = Date.parse('2026-12-01T12:00:00Z');
const row = (date, price) => [date, 1, price, 1, price, price];

test('uses the last observation date for the median and ignores invalid and future data', () => {
  const report = summarize({ list: [
    row('2026-11-18', 140), row('2026-11-24', 100), row('2026-11-24', 10_000),
    row('2026-11-22', 120), row('2026-11-10', 1_000), row('2026-12-02', 5_000),
    row('2026-11-31', 5_000), row('2026-11-23', 0),
  ] }, now);
  assert.equal(report.date, '2026-11-24');
  assert.equal(report.median, 120);
  assert.equal(report.days, 3);
  assert.equal(compareOffer(report, 150), 25);
});

test('skips comparison for old history or a small number of observations', () => {
  const old = summarize({ list: [row('2026-11-01', 100), row('2026-10-30', 100), row('2026-10-25', 100)] }, now);
  const stale = summarize({ list: [row('2026-10-31', 100)] }, now);
  const sparse = summarize({ list: [row('2026-11-27', 100)] }, now);
  assert.equal(old.freshness, 'old');
  assert.equal(stale.freshness, 'stale');
  assert.equal(compareOffer(old, 125), null);
  assert.equal(compareOffer(sparse, 125), null);
  assert.equal(summarize({ list: [row('2027-01-01', 100)] }, now), null);
});

test('decodes Windows-1251 and searches names across both sides', () => {
  const records = readSnapshot(Buffer.from([123, 34, 168, 235, 234, 224, 34, 58, 123, 125, 125]));
  const sell = { records: { 'Ёлка украшенная': {} } };
  assert.deepEqual(searchItems({ buy: { records }, sell }, 'ЕЛКА'), {
    items: ['Ёлка', 'Ёлка украшенная'], total: 2,
  });
  assert.deepEqual(listServers([
    'info_users_buy_phoenix.json', 'info_users_sell_phoenix.json', 'info_users_buy_vc.json', '../private.json',
  ]), ['phoenix']);
});
