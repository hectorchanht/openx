import assert from 'node:assert';
import {parseTrends,categorize} from '../src/worker.js';
const html='<span class=trend-name><a href="https://twitter.com/search?q=Christmas" class=trend-link>Christmas</a><span class=tweet-count data-count=7634602>7.6M</span></span><span class=trend-name><a href="https://twitter.com/search?q=%23ProBowlVote" class=trend-link>#ProBowlVote</a></span>';
const t=parseTrends(html);
assert.equal(t.length,2); assert.equal(t[0].count,7634602); assert.equal(t[0].cat,'holiday'); assert.equal(t[1].rank,2);
assert.equal(categorize('Bitcoin ETF'),'crypto'); assert.equal(categorize('Random Thing'),'other');
const src=await import('node:fs').then(fs=>fs.readFileSync(new URL('../src/worker.js',import.meta.url),'utf8'));
for(const s of ['og:image','summary_large_image','history.pushState','popstate','max-width:100%','scheduled','/api/v1/trends','/api/v1/search','/history','tools/list','tools/call','get_trending','topic_history','archiveSnap','topic_index','daily_rollups','Access-Control-Allow-Origin','historical record']) assert.ok(src.includes(s),'missing '+s);
console.log('SMOKE CHECKS PASS');
await import('./worker.test.mjs'); // behaviour suite; reports below and sets the exit code
