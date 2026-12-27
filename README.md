# OpenX — X Trending Topics Explorer (Dawn Studio)

**[繁體中文](README.md) | [English](README.en.md)**

按地區及時段分類瀏覽 X 熱門話題，並可搜尋熱門話題
（X 本身未有做好的一環）。線上版本：https://openx.gowithin.workers.dev

- 資料：trends24.in 公開頁面（無須登入，不用付費 X API），由 server-side 解析，
  在 KV cache 15 分鐘；每小時 snapshots 長期存檔於 D1（openx-history），附話題的 first／peak／last-seen index + 每日 rollups。OpenX 是一份歷史紀錄，記下世界正在談論甚麼、正在發生甚麼，以及曾經發生甚麼。
- 地區：全球、美國、加拿大、英國、日本、韓國、新加坡、馬來西亞、泰國、
  菲律賓、印尼、澳洲、印度、德國、法國、巴西。
  （來源暫未涵蓋香港／台灣。）
- URL = state：?r=region&c=category&t=now|1h|6h|24h&q=search&topic=name，可分享。
- Stack：單一 Cloudflare Worker + KV，cron */15。預設深色、no glass、no stretch。
- Deploy：python3 scripts/deploy.py · Test：node test/test.mjs

- API：/api/v1/trends?region=&category=&at= · /api/v1/search?q= · /api/v1/topics/:topic/history · /api/v1/regions · /api/v1/stats；文件在 /api
- MCP：streamable HTTP，位於 /mcp；tools 為 get_trending、search_topics、topic_history、list_regions
