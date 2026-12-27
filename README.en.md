# OpenX — X Trending Topics Explorer (Dawn Studio)

**[繁體中文](README.md) | [English](README.en.md)**

Categorized X hot topics by region and time slice, with hot-topic search
(the thing X itself doesn't provide well). Live: https://openx.gowithin.workers.dev

- Data: trends24.in public pages (no login, no paid X API), parsed server-side,
  cached 15 min in KV; hourly snapshots archived long-term in D1 (openx-history) with topic first/peak/last-seen index + daily rollups — OpenX is the historical record of what the world is talking about, happening and happened.
- Regions: Global, US, Canada, UK, Japan, Korea, Singapore, Malaysia, Thailand,
  Philippines, Indonesia, Australia, India, Germany, France, Brazil.
  (HK/TW not covered by source yet.)
- URL = state: ?r=region&c=category&t=now|1h|6h|24h&q=search&topic=name — shareable.
- Stack: single Cloudflare Worker + KV, cron */15. Default dark, no glass, no stretch.
- Deploy: python3 scripts/deploy.py · Test: node test/test.mjs

- API: /api/v1/trends?region=&category=&at= · /api/v1/search?q= · /api/v1/topics/:topic/history · /api/v1/regions · /api/v1/stats — docs at /api
- MCP: streamable HTTP at /mcp — tools get_trending, search_topics, topic_history, list_regions
