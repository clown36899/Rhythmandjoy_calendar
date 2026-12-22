import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

for (const dir of ['', 'site-preview/calendar-v11/']) {
  const file = new URL('../www/calendar_set/calendar_v10/' + dir + 'server-calendar-sync.js', import.meta.url);
  const slot = (id, start, end) => ({ id, start: start + '+09:00', end: end + '+09:00' });
  const live = slot('live', '2026-08-24T12:00', '2026-08-24T13:00');
  const index = { coverageStart: '2026-08-24', contentHash: 'a', history: {
    '2026-07': 'j', '2026-08': 'a'
  }, events: [live, slot('after', '2026-08-25T00:00', '2026-08-25T01:00')] };
  const july = [slot('overnight', '2026-07-31T23:00', '2026-08-01T01:00'),
    slot('before', '2026-07-31T22:00', '2026-08-01T00:00')];
  const august = [slot('old', '2026-08-23T10:00', '2026-08-23T11:00'), {...live, id: 'duplicate'}];
  let failIndex = true, failMonth = true, incomplete, redraws = 0, requests = 0;
  const window = {};
  const fetch = async url => {
    const main = url.endsWith('events.json');
    const aug = url.includes('2026-08');
    if (aug) requests++;
    if (main ? failIndex : aug && failMonth) return { ok: false, status: 503 };
    return { ok: true, json: async () => structuredClone(main ? index : {events: aug ? august : july}) };
  };
  runInNewContext(readFileSync(file, 'utf8'), {window, fetch, clearTimeout, console: {warn() {}}});
  const sync = window.RhythmjoyServerCalendarSync.create({
    onStatus: value => { incomplete = value; }, onSyncComplete: () => redraws++
  });
  const read = async () => Array.from(await sync.readEventsInRange(
    '2026-08-01T00:00+09:00', '2026-08-25T00:00+09:00'), x => x.id);
  await assert.rejects(read, /503/);
  assert.equal(incomplete, true);
  failIndex = false;
  await sync.refresh();
  assert.equal(redraws, 1);
  await Promise.all([read(), read()]).then(results => {
    for (const ids of results) assert.deepEqual(ids, ['overnight', 'live']);
  });
  assert.equal(requests, 1);
  assert.equal(incomplete, true);
  failMonth = false;
  await sync.refresh();
  assert.equal(redraws, 2);
  assert.equal(incomplete, false);
  assert.deepEqual(await read(), ['overnight', 'old', 'live']);
  assert.equal(requests, 2);
  index.history['2026-08'] = 'b';
  august.shift();
  await sync.refresh();
  assert.deepEqual(await read(), ['overnight', 'live']);
  delete index.history;
  await sync.refresh();
  assert.deepEqual(await read(), ['live']);
  console.log(dir || 'v10', 'OK');
}
