# OpenX — X Trending Topics Explorer (Dawn Studio)

Categorized X hot topics by region and time slice, with hot-topic search
(the thing X itself doesn't provide well). Live: https://openx.gowithin.workers.dev

- Data: trends24.in public pages (no login, no paid X API), parsed server-side,
  cached 15 min in KV; hourly snapshots retained 8 days for time slices + topic curves.
- Regions: Global, US, Canada, UK, Japan, Korea, Singapore, Malaysia, Thailand,
  Philippines, Indonesia, Australia, India, Germany, France, Brazil.
  (HK/TW not covered by source yet.)
- URL = state: ?r=region&c=category&t=now|1h|6h|24h&q=search&topic=name — shareable.
- Stack: single Cloudflare Worker + KV, cron */15. Default dark, no glass, no stretch.
- Deploy: python3 scripts/deploy.py · Test: node test/test.mjs
