// Behaviour tests for the Worker: archive (KV + D1), REST API, MCP, cron.
// Runs offline: KV is a Map, D1 is an in-memory node:sqlite database, fetch is stubbed.
// Tests marked `todo` pin the CORRECT behaviour for known product bugs: they report
// without failing the suite. Remove the `todo` when the bug is fixed.
import assert from 'node:assert/strict';
import {test, mock} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import worker, {parseTrends} from '../src/worker.js';

const NOW = Date.parse('2026-12-28T12:05:00Z');
const MIN = 60_000, HOUR = 60 * MIN;
const ORIGIN = 'https://openx.test';

// The repo holds no D1 migration, so this schema is inferred from the worker's own SQL
// (columns, and the conflict targets of its upserts). Update it if one is ever committed.
const SCHEMA = `
CREATE TABLE snapshots(region TEXT,hour TEXT,at INTEGER,trends TEXT,PRIMARY KEY(region,hour));
CREATE TABLE topic_index(topic_lower TEXT,region TEXT,topic TEXT,category TEXT,first_seen INTEGER,last_seen INTEGER,peak_count INTEGER,peak_rank INTEGER,appearances INTEGER,PRIMARY KEY(topic_lower,region));
CREATE TABLE daily_rollups(region TEXT,day TEXT,topic_lower TEXT,topic TEXT,category TEXT,best_rank INTEGER,peak_count INTEGER,hours INTEGER,PRIMARY KEY(region,day,topic_lower));`;

function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({results: db.prepare(sql).all(...args)}),
    run: () => db.prepare(sql).run(...args),
  });
  return {
    raw: db,
    prepare: sql => stmt(sql),
    batch: async stmts => {
      db.exec('BEGIN');
      try { stmts.forEach(s => s.run()); db.exec('COMMIT'); }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}
function fakeKV(pageSize = 1000) {
  const m = new Map(), opts = new Map();
  return {
    m, opts,
    get: async (k, type) => { const v = m.get(k); return v === undefined ? null : type === 'json' ? JSON.parse(v) : v; },
    put: async (k, v, o) => { m.set(k, v); opts.set(k, o); },
    list: async ({prefix = '', cursor} = {}) => {
      const all = [...m.keys()].filter(k => k.startsWith(prefix)).sort(), start = +(cursor || 0);
      const complete = start + pageSize >= all.length;
      return {keys: all.slice(start, start + pageSize).map(name => ({name})), list_complete: complete, ...(complete ? {} : {cursor: String(start + pageSize)})};
    },
  };
}
const span = ([name, count]) => `<span class=trend-name><a href="https://twitter.com/search?q=x" class=trend-link>${name}</a>${count == null ? '' : `<span class=tweet-count data-count=${count}>n</span>`}</span>`;
const page = topics => topics.map(span).join('');
const US = [['Christmas', 500], ['Bitcoin', 900], ['Random Thing']];

let ipSeq = 0;
function setup(t, {topics = US, db = true, pageSize, at = NOW} = {}) {
  mock.timers.enable({apis: ['Date'], now: at});
  const calls = [];
  const state = {topics, status: 200};
  mock.method(globalThis, 'fetch', async url => {
    calls.push(String(url));
    return new Response(page(state.topics), {status: state.status});
  });
  t.after(() => { mock.timers.reset(); mock.restoreAll(); });
  const env = {KV: fakeKV(pageSize), ...(db ? {DB: fakeD1()} : {})};
  const ip = `test-${++ipSeq}`; // own rate-limit bucket per test
  const request = (path, init = {}) => worker.fetch(new Request(ORIGIN + path, {...init, headers: {'cf-connecting-ip': ip, ...init.headers}}), env);
  const get = async path => { const res = await request(path); return {status: res.status, body: await res.json()}; };
  const rpc = async body => { const res = await request('/mcp', {method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body)}); return {status: res.status, body: await res.json()}; };
  const tool = async (name, args) => (await rpc({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}})).body;
  const rows = sql => env.DB.raw.prepare(sql).all().map(r => ({...r}));
  return {env, calls, state, request, get, rpc, tool, rows};
}
const snap = (region, at, trends) => ({region, at, trends: trends.map(([name, count = null], i) => ({rank: i + 1, name, count, cat: 'other'}))});
const hourOf = at => new Date(at).toISOString().slice(0, 13);
const seedKV = (env, s) => env.KV.m.set(`snap:${s.region}:${hourOf(s.at)}`, JSON.stringify(s));
const seedDB = (env, s) => env.DB.raw.prepare('INSERT INTO snapshots VALUES(?,?,?,?)').run(s.region, hourOf(s.at), s.at, JSON.stringify(s.trends));

// ---------- parser ----------
test('parseTrends: case-insensitive dedupe keeps ranks contiguous; caps at 50', () => {
  assert.deepEqual(parseTrends(page([['A'], ['a', 5], ['B', 7]])).map(t => [t.rank, t.name, t.count]), [[1, 'A', null], [2, 'B', 7]]);
  assert.equal(parseTrends(page(Array.from({length: 60}, (_, i) => ['topic' + i]))).length, 50);
  assert.deepEqual(parseTrends('<html>redesigned</html>'), []);
});
test('parseTrends: a topic with an empty data-count (live markup, 2026-12-28) has a null count', () => {
  const li = (name, count) => `<li><span class=trend-name><a href="https://twitter.com/search?q=x" class=trend-link>${name}</a><span class=tweet-count data-count=${count}></span></span></li>`;
  assert.deepEqual(parseTrends(li('Shump', '""') + li('Cuban', 20)).map(t => [t.name, t.count]), [['Shump', null], ['Cuban', 20]]);
});
test('parseTrends decodes HTML entities in topic names', {todo: 'BUG: names keep raw entities, e.g. "R&amp;B"'}, () => {
  assert.equal(parseTrends(page([['R&amp;B', 1]]))[0].name, 'R&B');
});

// ---------- fetch, cache, archive ----------
test('trends: fetches the region page, then serves cache for 15 minutes', async t => {
  const x = setup(t);
  const first = await x.get('/api/v1/trends?region=japan');
  assert.equal(first.status, 200);
  assert.equal(first.body.at, NOW);
  assert.deepEqual(first.body.trends.map(r => r.name), ['Christmas', 'Bitcoin', 'Random Thing']);
  assert.deepEqual(x.calls, ['https://trends24.in/japan/']);
  mock.timers.tick(15 * MIN - 1);
  await x.get('/api/v1/trends?region=japan');
  assert.equal(x.calls.length, 1);
  mock.timers.tick(1);
  assert.equal((await x.get('/api/v1/trends?region=japan')).body.at, NOW + 15 * MIN);
  assert.equal(x.calls.length, 2);
});
test('a fetch writes an hourly KV snapshot (8-day TTL) and all three D1 tables', async t => {
  const x = setup(t);
  await x.get('/api/v1/trends?region=japan');
  assert.equal((await x.env.KV.get('snap:japan:2026-12-28T12', 'json')).trends.length, 3);
  assert.deepEqual(x.env.KV.opts.get('snap:japan:2026-12-28T12'), {expirationTtl: 8 * 86400});
  assert.deepEqual(x.rows('SELECT region,hour,at FROM snapshots'), [{region: 'japan', hour: '2026-12-28T12', at: NOW}]);
  assert.deepEqual(x.rows("SELECT * FROM topic_index WHERE topic_lower='bitcoin'"), [{topic_lower: 'bitcoin', region: 'japan', topic: 'Bitcoin', category: 'crypto', first_seen: NOW, last_seen: NOW, peak_count: 900, peak_rank: 2, appearances: 1}]);
  assert.equal(x.rows("SELECT * FROM daily_rollups WHERE day='2026-12-28'").length, 3);
});
test('archive upsert keeps first_seen, best rank and peak count across snapshots', async t => {
  const x = setup(t, {topics: [['Alpha', 900], ['Beta', 10]]});
  await x.get('/api/v1/trends?region=japan');
  mock.timers.tick(HOUR);
  x.state.topics = [['Beta', 50], ['ALPHA', 100]];
  await x.get('/api/v1/trends?region=japan');
  const [a, b] = x.rows('SELECT topic,first_seen,last_seen,peak_count,peak_rank,appearances FROM topic_index ORDER BY topic_lower');
  assert.deepEqual(a, {topic: 'ALPHA', first_seen: NOW, last_seen: NOW + HOUR, peak_count: 900, peak_rank: 1, appearances: 2});
  assert.deepEqual(b, {topic: 'Beta', first_seen: NOW, last_seen: NOW + HOUR, peak_count: 50, peak_rank: 1, appearances: 2});
  assert.deepEqual(x.rows("SELECT best_rank,peak_count,hours FROM daily_rollups WHERE topic_lower='alpha'"), [{best_rank: 1, peak_count: 900, hours: 2}]);
});
test('daily_rollups.hours counts distinct hours, not 15-minute snapshots', {todo: 'BUG: hours+1 runs on every 15-min archive, so one hour counts up to 4'}, async t => {
  const x = setup(t, {topics: [['Alpha', 1]], at: Date.parse('2026-12-28T12:00:00Z')});
  for (let i = 0; i < 4; i++) { await x.get('/api/v1/trends?region=japan'); mock.timers.tick(15 * MIN); }
  assert.equal(x.rows('SELECT hours FROM daily_rollups')[0].hours, 1);
});
test('a D1 outage does not break live trends', async t => {
  const x = setup(t);
  x.env.DB.batch = async () => { throw new Error('D1 down'); };
  const {status, body} = await x.get('/api/v1/trends?region=japan');
  assert.equal(status, 200);
  assert.equal(body.trends.length, 3);
});
test('source error or unparseable page is a 502 and is never cached or archived', async t => {
  const x = setup(t);
  x.state.status = 503;
  assert.deepEqual(await x.get('/api/v1/trends'), {status: 502, body: {error: 'source 503'}});
  x.state.status = 200; x.state.topics = [];
  assert.deepEqual(await x.get('/api/v1/trends'), {status: 502, body: {error: 'parse empty'}});
  assert.equal(x.env.KV.m.size, 0);
  assert.equal(x.rows('SELECT * FROM snapshots').length, 0);
});
test('cron refreshes all 16 regions and one failing region does not stop the rest', async t => {
  const x = setup(t);
  mock.method(globalThis, 'fetch', async url => {
    if (url.includes('/canada/')) throw new Error('boom');
    return new Response(page(US));
  });
  await worker.scheduled({}, x.env);
  const regions = x.rows('SELECT region FROM snapshots').map(r => r.region);
  assert.equal(regions.length, 15);
  assert.ok(regions.includes('brazil') && !regions.includes('canada'));
});
test('backfill copies every KV page into D1 exactly once', async t => {
  const x = setup(t, {pageSize: 2});
  for (let i = 1; i <= 5; i++) seedKV(x.env, snap('japan', NOW - i * HOUR, [['Alpha', i]]));
  assert.equal((await x.get('/api/v1/stats')).body.snaps, 5);
  await x.get('/api/v1/stats');
  assert.equal(x.rows('SELECT appearances FROM topic_index')[0].appearances, 5);
});

// ---------- REST ----------
test('category filter keeps original ranks', async t => {
  const {body} = await setup(t).get('/api/v1/trends?region=japan&category=crypto');
  assert.deepEqual(body.trends, [{rank: 2, name: 'Bitcoin', count: 900, cat: 'crypto'}]);
});
test('?at= returns the newest snapshot at or before that time (epoch ms and ISO)', async t => {
  const x = setup(t);
  for (const h of [1, 3, 5]) seedDB(x.env, snap('japan', NOW - h * HOUR, [['h' + h]]));
  seedDB(x.env, snap('korea', NOW - 2 * HOUR, [['other region']]));
  const at = NOW - 2 * HOUR;
  for (const q of [String(at), new Date(at).toISOString()]) {
    const {body} = await x.get(`/api/v1/trends?region=japan&at=${q}`);
    assert.equal(body.at, NOW - 3 * HOUR);
    assert.equal(body.trends[0].name, 'h3');
  }
  assert.deepEqual(x.calls, [], 'history must not hit the live source');
});
test('?at= before any data is empty; an unparseable at is a 400', async t => {
  const x = setup(t);
  const {status, body} = await x.get('/api/v1/trends?region=japan&at=1000');
  assert.deepEqual([status, body.at, body.trends], [200, null, []]);
  assert.equal((await x.get('/api/v1/trends?at=yesterday')).status, 400);
});
test('?at= falls back to the KV hourly snapshot when D1 is absent', async t => {
  const x = setup(t, {db: false});
  seedKV(x.env, snap('japan', NOW - HOUR, [['from kv']]));
  assert.equal((await x.get(`/api/v1/trends?region=japan&at=${NOW - HOUR}`)).body.trends[0].name, 'from kv');
});
test('an unknown region is not answered with global data under its name', {todo: 'BUG: region=atlantis returns global trends labelled "atlantis"'}, async t => {
  const {status, body} = await setup(t).get('/api/v1/trends?region=atlantis');
  assert.ok(status === 400 || status === 404 || body.region === 'global', `got ${status} region=${body.region} with ${body.trends?.length} trends`);
});
test('search: q required; merges regions by count; includes the historical index', async t => {
  const x = setup(t);
  assert.equal((await x.get('/api/v1/search')).status, 400);
  await x.get('/api/v1/trends?region=japan');
  mock.timers.tick(1);
  x.state.topics = [['Bitcoin ETF', 5000]];
  await x.get('/api/v1/trends?region=korea');
  const {body} = await x.get('/api/v1/search?q=BITCOIN');
  assert.deepEqual(body.hits.map(h => [h.region, h.name, h.count]), [['korea', 'Bitcoin ETF', 5000], ['japan', 'Bitcoin', 900]]);
  assert.deepEqual(body.index.map(r => r.topic), ['Bitcoin ETF', 'Bitcoin']);
});
test('search treats % and _ as literal text', {todo: 'BUG: LIKE wildcards in q are not escaped, so q=% matches the whole index'}, async t => {
  const x = setup(t);
  await x.get('/api/v1/trends?region=japan');
  assert.deepEqual((await x.get('/api/v1/search?q=%25')).body.index, []);
});
test('topic history: decodes the name, filters by region, orders points by time', async t => {
  const x = setup(t, {topics: [['New Year', 10]]});
  await x.get('/api/v1/trends?region=japan');
  await x.get('/api/v1/trends?region=korea');
  mock.timers.tick(HOUR);
  x.state.topics = [['Other'], ['new year', 30]];
  await x.get('/api/v1/trends?region=japan');
  const all = (await x.get('/api/v1/topics/New%20Year/history')).body;
  assert.equal(all.topic, 'New Year');
  assert.deepEqual(all.index.map(r => r.region), ['japan', 'korea']);
  assert.equal(all.points.length, 3);
  const jp = (await x.get('/api/v1/topics/New%20Year/history?region=japan')).body;
  assert.deepEqual(jp.points, [{region: 'japan', at: NOW, rank: 1, count: 10}, {region: 'japan', at: NOW + HOUR, rank: 2, count: 30}]);
  assert.equal(jp.index.length, 1);
});
test('topic history includes the latest snapshot once the archive exceeds 500 rows', {todo: 'BUG: ORDER BY at ASC LIMIT 500 keeps the OLDEST 500 rows (~31 h at 16 regions), so recent points vanish'}, async t => {
  const x = setup(t);
  for (let h = 0; h < 40; h++) for (let r = 0; r < 16; r++) seedDB(x.env, snap('r' + r, NOW - h * HOUR, [['Alpha', 1]]));
  const {points} = (await x.get('/api/v1/topics/alpha/history')).body;
  assert.equal(points.at(-1).at, NOW);
});
test('a malformed percent-escape in the topic path is a client error', {todo: 'BUG: decodeURIComponent throws and surfaces as 502'}, async t => {
  assert.equal((await setup(t).get('/api/v1/topics/%E0%A4%A/history')).status, 400);
});
test('stats counts snapshots and topics', async t => {
  const x = setup(t);
  await x.get('/api/v1/trends?region=japan');
  assert.deepEqual((await x.get('/api/v1/stats')).body, {app: 'openx', regions: 16, snaps: 1, topics: 3, first_at: NOW, last_at: NOW});
});
test('rate limit: 120 per minute per IP, then 429, then resets; legacy routes exempt', async t => {
  const x = setup(t);
  for (let i = 0; i < 120; i++) assert.equal((await x.request('/api/v1/regions')).status, 200);
  assert.equal((await x.request('/api/v1/regions')).status, 429);
  assert.equal((await x.request('/mcp')).status, 429);
  assert.equal((await x.request('/api/regions')).status, 200);
  assert.equal((await x.request('/api/v1/regions', {headers: {'cf-connecting-ip': 'someone-else'}})).status, 200);
  mock.timers.tick(MIN + 1);
  assert.equal((await x.request('/api/v1/regions')).status, 200);
});
test('CORS preflight, health, docs and app shell', async t => {
  const x = setup(t);
  const pre = await x.request('/api/v1/trends', {method: 'OPTIONS'});
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
  assert.match(pre.headers.get('access-control-allow-headers'), /Mcp-Session-Id/);
  assert.deepEqual((await x.get('/health')).body, {ok: true, app: 'openx'});
  for (const p of ['/', '/api']) assert.match((await x.request(p)).headers.get('content-type'), /^text\/html/);
});

// ---------- web UI endpoints ----------
test('/api/trends slices: now is live, 6h reads the archive', async t => {
  const x = setup(t);
  seedDB(x.env, snap('global', NOW - 6 * HOUR, [['six hours ago']]));
  assert.equal((await x.get('/api/trends?slice=6h')).body.trends[0].name, 'six hours ago');
  assert.equal(x.calls.length, 0);
  assert.equal((await x.get('/api/trends')).body.trends[0].name, 'Christmas');
  assert.deepEqual(x.calls, ['https://trends24.in/']);
});
test('/api/globe: 15 spots without global, totals summed, dead source gives empty spots', async t => {
  const x = setup(t);
  const {spots} = (await x.get('/api/globe')).body;
  assert.equal(spots.length, 15);
  assert.ok(!spots.some(s => s.region === 'global'));
  assert.deepEqual(spots.find(s => s.region === 'japan'), {region: 'japan', label: '🇯🇵 Japan', at: NOW, total: 1400, top: 'Christmas', topics: 3});
  x.env.KV.m.clear(); x.state.status = 500;
  const dead = await x.get('/api/globe');
  assert.equal(dead.status, 200);
  assert.ok(dead.body.spots.every(s => s.at === null && s.topics === 0 && s.top === null));
});
test('/api/topic curve is time-ordered with null gaps, for that region only', async t => {
  const x = setup(t);
  seedKV(x.env, snap('japan', NOW - 2 * HOUR, [['Alpha', 5]]));
  seedKV(x.env, snap('japan', NOW - HOUR, [['Beta', 9]]));
  seedKV(x.env, snap('korea', NOW - HOUR, [['Alpha', 99]]));
  assert.deepEqual((await x.get('/api/topic?region=japan&name=alpha')).body.points, [{at: NOW - 2 * HOUR, rank: 1, count: 5}, {at: NOW - HOUR, rank: null, count: null}]);
});

// ---------- MCP ----------
test('MCP handshake: initialize, notification, ping, tools/list', async t => {
  const x = setup(t);
  const init = (await x.rpc({jsonrpc: '2.0', id: 0, method: 'initialize', params: {protocolVersion: '2025-06-18'}})).body;
  assert.equal(init.id, 0, 'id 0 must be echoed, not nulled');
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'openx');
  const note = await x.request('/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'})});
  assert.equal(note.status, 202);
  assert.equal(await note.text(), '');
  assert.deepEqual((await x.rpc({jsonrpc: '2.0', id: 'a', method: 'ping'})).body, {jsonrpc: '2.0', id: 'a', result: {}});
  const {tools} = (await x.rpc({jsonrpc: '2.0', id: 2, method: 'tools/list'})).body.result;
  assert.deepEqual(tools.map(d => d.name), ['get_trending', 'search_topics', 'topic_history', 'list_regions']);
  assert.ok(tools.every(d => d.description && d.inputSchema.type === 'object'));
});
test('MCP tools return the same data as REST, as text and structuredContent', async t => {
  const x = setup(t);
  const pairs = [
    ['get_trending', {region: 'japan', category: 'crypto'}, '/api/v1/trends?region=japan&category=crypto'],
    ['search_topics', {query: 'bit'}, '/api/v1/search?q=bit'],
    ['topic_history', {topic: 'Bitcoin', region: 'japan'}, '/api/v1/topics/Bitcoin/history?region=japan'],
  ];
  for (const [name, args, path] of pairs) {
    const {result} = await x.tool(name, args);
    assert.deepEqual(result.structuredContent, (await x.get(path)).body, name);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent, name);
  }
  assert.equal((await x.tool('list_regions')).result.structuredContent.regions.length, 16);
});
test('MCP get_trending at a past time reads the archive', async t => {
  const x = setup(t);
  seedDB(x.env, snap('japan', NOW - 3 * HOUR, [['past']]));
  const {result} = await x.tool('get_trending', {region: 'japan', at: new Date(NOW - HOUR).toISOString()});
  assert.equal(result.structuredContent.trends[0].name, 'past');
  assert.equal(x.calls.length, 0);
});
test('MCP errors: parse error, unknown method, unknown tool, wrong HTTP verb', async t => {
  const x = setup(t);
  const bad = await x.rpc('{not json');
  assert.deepEqual([bad.status, bad.body.error.code], [400, -32700]);
  assert.equal((await x.rpc({jsonrpc: '2.0', id: 1, method: 'nope'})).body.error.code, -32601);
  assert.match((await x.tool('nope', {})).error.message, /unknown tool nope/);
  assert.equal((await x.request('/mcp', {method: 'DELETE'})).status, 405);
  assert.equal((await x.get('/mcp')).body.transport, 'streamable-http');
});
