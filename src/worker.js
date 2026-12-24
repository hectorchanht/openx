// OpenX — X trending topics explorer (Dawn Studio)
// Data: trends24.in public pages (no login, no X API). Snapshots in KV hourly.
const REGIONS = [
  ["global","🌐 Global",""],["united-states","🇺🇸 US","united-states"],["canada","🇨🇦 Canada","canada"],
  ["united-kingdom","🇬🇧 UK","united-kingdom"],["japan","🇯🇵 Japan","japan"],["korea","🇰🇷 Korea","korea"],
  ["singapore","🇸🇬 Singapore","singapore"],["malaysia","🇲🇾 Malaysia","malaysia"],["thailand","🇹🇭 Thailand","thailand"],
  ["philippines","🇵🇭 Philippines","philippines"],["indonesia","🇮🇩 Indonesia","indonesia"],["australia","🇦🇺 Australia","australia"],
  ["india","🇮🇳 India","india"],["germany","🇩🇪 Germany","germany"],["france","🇫🇷 France","france"],["brazil","🇧🇷 Brazil","brazil"],
];
const CATS = [
  ["sports","🏟 Sports",/\b(nfl|nba|mlb|nhl|fifa|bowl|packers|bears|giants|lakers|yankees|football|soccer|tennis|golf|ufc|olympic|pro ?bowl|touchdown|goal)\b/i],
  ["politics","🏛 Politics",/\b(trump|biden|president|senate|congress|election|vote|minister|government|war|military|erdogan|putin)\b/i],
  ["tech","💻 Tech",/\b(ai|iphone|apple|google|microsoft|tesla|spacex|starlink|chatgpt|openai|nvidia|android|samsung)\b/i],
  ["crypto","🪙 Crypto",/\b(bitcoin|btc|ethereum|eth|crypto|solana|doge|onchain|token|nft)\b/i],
  ["entertainment","🎬 Entertainment",/\b(movie|film|album|song|concert|netflix|disney|anime|kpop|bts|taylor|beyonce|grammy|oscar)\b/i],
  ["holiday","🎄 Holiday",/\b(christmas|xmas|santa|holiday|navidad|noel|new year|halloween|thanksgiving|easter)\b/i],
];
export function categorize(name){ for(const [id,,re] of CATS) if(re.test(name)) return id; return "other"; }
export function parseTrends(html){
  const out=[]; const seen=new Set();
  const re=/<span class=trend-name><a href="https:\/\/twitter\.com\/search\?q=([^"]*)" class=trend-link>([^<]+)<\/a>(?:<span class=tweet-count data-count=(\d+)>[^<]*<\/span>)?/g;
  let m; while((m=re.exec(html)) && out.length<50){
    const name=m[2].trim(); if(!name||seen.has(name.toLowerCase())) continue; seen.add(name.toLowerCase());
    out.push({rank:out.length+1,name,count:m[3]?+m[3]:null,cat:categorize(name)});
  }
  return out;
}
async function fetchRegion(env, slug){
  const url = slug?`https://trends24.in/${slug}/`:"https://trends24.in/";
  const r = await fetch(url,{headers:{"User-Agent":"Mozilla/5.0 OpenX/1.0 (+https://openx.gowithin.workers.dev)"}});
  if(!r.ok) throw new Error("source "+r.status);
  const trends = parseTrends(await r.text());
  if(!trends.length) throw new Error("parse empty");
  return trends;
}
async function getTrends(env, region){
  const meta = REGIONS.find(r=>r[0]===region) || REGIONS[0];
  const cacheKey = `cache:${meta[0]}`;
  const cached = await env.KV.get(cacheKey,"json");
  if(cached && Date.now()-cached.at < 15*60*1000) return cached;
  const trends = await fetchRegion(env, meta[2]);
  const snap = {region:meta[0], at:Date.now(), trends};
  await env.KV.put(cacheKey, JSON.stringify(snap));
  const hour = new Date(snap.at).toISOString().slice(0,13);
  await env.KV.put(`snap:${meta[0]}:${hour}`, JSON.stringify(snap), {expirationTtl: 8*86400});
  return snap;
}
async function sliceTrends(env, region, slice){
  if(slice==="now") return getTrends(env, region);
  const hours = {"1h":1,"6h":6,"24h":24}[slice]||0;
  const target = new Date(Date.now()-hours*3600*1000).toISOString().slice(0,13);
  const snap = await env.KV.get(`snap:${region}:${target}`,"json");
  return snap || {region, at:null, trends:[], note:"snapshot not yet accumulated for this slice"};
}
async function searchAll(env, q){
  const needle=q.toLowerCase(); const hits=[];
  for(const [id] of REGIONS){
    const snap = await env.KV.get(`cache:${id}`,"json");
    if(!snap) continue;
    for(const t of snap.trends) if(t.name.toLowerCase().includes(needle))
      hits.push({region:id, at:snap.at, ...t});
  }
  return hits.sort((a,b)=>(b.count||0)-(a.count||0));
}
async function topicCurve(env, region, name){
  const list = await env.KV.list({prefix:`snap:${region}:`});
  const points=[];
  for(const k of list.keys.slice(-48)){
    const snap = await env.KV.get(k.name,"json"); if(!snap) continue;
    const t = snap.trends.find(x=>x.name.toLowerCase()===name.toLowerCase());
    points.push({at:snap.at, rank:t?t.rank:null, count:t?t.count:null});
  }
  return points.sort((a,b)=>a.at-b.at);
}
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"Content-Type":"application/json","Cache-Control":"public,max-age=60"}});
export default {
  async scheduled(event, env){
    for(const [id] of REGIONS){ try{ await getTrends(env,id); }catch(e){} }
  },
  async fetch(req, env){
    const url=new URL(req.url); const p=url.pathname;
    try{
      if(p==="/api/regions") return json({regions:REGIONS.map(r=>({id:r[0],label:r[1]})),categories:CATS.map(c=>({id:c[0],label:c[1]})).concat([{id:"other",label:"✦ Other"}])});
      if(p==="/api/trends"){
        const region=url.searchParams.get("region")||"global";
        const slice=url.searchParams.get("slice")||"now";
        return json(await sliceTrends(env,region,slice));
      }
      if(p==="/api/globe"){
        const slice=url.searchParams.get("slice")||"now";
        const spots=[];
        for(const [id,label] of REGIONS){
          if(id==="global") continue;
          let snap=null;
          if(slice==="now"){ snap=await env.KV.get(`cache:${id}`,"json"); if(!snap){ try{snap=await getTrends(env,id);}catch(e){} } }
          else { const h={"1h":1,"6h":6,"24h":24}[slice]||0; snap=await env.KV.get(`snap:${id}:${new Date(Date.now()-h*3600*1000).toISOString().slice(0,13)}`,"json"); }
          const trends=snap?snap.trends:[];
          spots.push({region:id,label,at:snap?snap.at:null,total:trends.reduce((a,t)=>a+(t.count||0),0),top:trends[0]?trends[0].name:null,topics:trends.length});
        }
        return json({slice,spots});
      }
      if(p==="/api/search") return json({q:url.searchParams.get("q")||"",hits:await searchAll(env,url.searchParams.get("q")||"")});
      if(p==="/api/topic") return json({region:url.searchParams.get("region")||"global",name:url.searchParams.get("name")||"",points:await topicCurve(env,url.searchParams.get("region")||"global",url.searchParams.get("name")||"")});
      if(p==="/og.png") return new Response(OG_PNG,{headers:{"Content-Type":"image/png","Cache-Control":"public,max-age=86400"}});
      if(p==="/health") return json({ok:true,app:"openx"});
      return new Response(HTML,{headers:{"Content-Type":"text/html;charset=utf-8","Cache-Control":"public,max-age=300"}});
    }catch(e){ return json({error:String(e.message||e)},502); }
  }
};
let OG_PNG; try{ OG_PNG = Uint8Array.from(atob("__OG_B64__"),c=>c.charCodeAt(0)); }catch(e){ OG_PNG = new Uint8Array(); }
const HTML = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>OpenX — X Trending Topics by Region & Time</title>
<meta name="description" content="Categorized X (Twitter) trending topics by region and time slice, with hot-topic search X itself doesn't give you.">
<meta property="og:title" content="OpenX — X Trending Topics by Region & Time">
<meta property="og:description" content="Categorized hot topics, every region, every time slice, searchable.">
<meta property="og:type" content="website"><meta property="og:url" content="https://openx.gowithin.workers.dev/">
<meta property="og:site_name" content="OpenX">
<meta property="og:image" content="https://openx.gowithin.workers.dev/og.png">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:image:alt" content="OpenX — X trending topics explorer">
<meta name="twitter:card" content="summary_large_image">
<style>
:root{--bg:#0b0e14;--surface:#151a24;--surface2:#1c2331;--text:#eef2f8;--muted:#93a1b5;--border:#263042;--accent:#2dd4bf;--on-accent:#04231e}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.45 -apple-system,system-ui,"Segoe UI",sans-serif}
header{position:sticky;top:0;background:var(--bg);padding:14px 16px 8px;border-bottom:1px solid var(--border);z-index:5}
h1{margin:0;font-size:26px;letter-spacing:-.5px}h1 b{color:var(--accent)}
.sub{color:var(--muted);font-size:13px;margin-top:2px}
.row{display:flex;gap:8px;overflow-x:auto;padding:10px 0 4px;scrollbar-width:none}.row::-webkit-scrollbar{display:none}
.chip{flex:0 0 auto;min-width:0;max-width:100%;padding:7px 13px;border-radius:999px;border:1px solid var(--border);background:var(--surface);color:var(--text);font-size:14px;cursor:pointer;white-space:nowrap}
.chip[aria-pressed=true]{background:var(--accent);color:var(--on-accent);border-color:var(--accent);font-weight:700}
.search{display:flex;gap:8px;margin-top:8px}
.search input{flex:1;min-width:0;padding:11px 14px;border-radius:12px;border:1px solid var(--border);background:var(--surface);color:var(--text);font-size:16px}
main{padding:12px 16px 40px;max-width:860px;margin:0 auto}
.meta{color:var(--muted);font-size:13px;margin:6px 0 12px}
ol{list-style:none;margin:0;padding:0;display:grid;gap:8px}
li{display:flex;align-items:center;gap:12px;background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:12px 14px;min-width:0;cursor:pointer}
.rank{font-weight:800;color:var(--accent);min-width:34px;text-align:right;font-variant-numeric:tabular-nums}
.name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
.count{color:var(--muted);font-variant-numeric:tabular-nums;font-size:14px}
.cat{font-size:12px;color:var(--muted);border:1px solid var(--border);border-radius:999px;padding:2px 8px;white-space:nowrap}
.detail{background:var(--surface2);border:1px solid var(--border);border-radius:14px;padding:14px;margin:0 0 12px}
.detail a{color:var(--accent)}
.bar{height:8px;background:var(--border);border-radius:99px;overflow:hidden;margin-top:6px}.bar i{display:block;height:100%;background:var(--accent)}
.empty{color:var(--muted);padding:28px 0;text-align:center}
.globeWrap{max-width:860px;margin:0 auto;padding:10px 16px 0;text-align:center}
#globe{width:min(92vw,460px);aspect-ratio:1;max-width:100%;touch-action:none;cursor:grab;border-radius:50%}
#globe:active{cursor:grabbing}
.globeHint{color:var(--muted);font-size:13px;margin-top:2px}
.timeRow{display:flex;align-items:center;gap:10px;max-width:460px;margin:8px auto 0}
.timeRow input{flex:1;min-width:0;accent-color:var(--accent);height:28px}
.timeRow b{min-width:44px;text-align:left;color:var(--accent)}
footer{color:var(--muted);font-size:12px;padding:0 16px 28px;max-width:860px;margin:0 auto}
@media(max-width:480px){.cat{display:none}h1{font-size:23px}}
</style></head><body>
<header><h1>Open<b>X</b></h1><div class="sub">X hot topics · by region · by time · searchable</div>
<div class="search"><input id="q" type="search" placeholder="🔎 Search hot topics across regions…" autocomplete="off"></div>
<nav class="row" id="regions" aria-label="Region"></nav>
<nav class="row" id="cats" aria-label="Category"></nav>
<nav class="row" id="slices" aria-label="Time slice"></nav></header>
<section class="globeWrap"><canvas id="globe" aria-label="Draggable Earth with trending hotspots"></canvas>
<div class="globeHint">🌍 Drag to spin · tap a glowing hotspot</div>
<div class="timeRow"><span>🕐</span><input id="timeSlider" type="range" min="0" max="3" step="1" value="0" aria-label="Time slice"><b id="timeLabel">Now</b></div></section>
<main><div class="meta" id="meta"></div><div id="detail"></div><ol id="list"></ol><div class="empty" id="empty" hidden></div></main>
<footer>Data: public trends snapshots, refreshed every 15 min · Dawn Studio · HK/TW not covered by source yet</footer>
<script>
const S={r:"global",c:"all",t:"now",q:"",topic:""};
const $=id=>document.getElementById(id);
function readURL(){const u=new URLSearchParams(location.search);S.r=u.get("r")||"global";S.c=u.get("c")||"all";S.t=u.get("t")||"now";S.q=u.get("q")||"";S.topic=u.get("topic")||"";$("q").value=S.q;}
function writeURL(push){const u=new URLSearchParams();if(S.r!=="global")u.set("r",S.r);if(S.c!=="all")u.set("c",S.c);if(S.t!=="now")u.set("t",S.t);if(S.q)u.set("q",S.q);if(S.topic)u.set("topic",S.topic);const s=u.toString()?"?"+u:"/";push?history.pushState(null,"",s):history.replaceState(null,"",s);}
const fmt=n=>n==null?"":n>=1e6?(n/1e6).toFixed(1)+"M":n>=1e3?(n/1e3).toFixed(1)+"K":n;
let META={regions:[],categories:[]};
function chips(el,items,key){el.innerHTML="";for(const it of items){const b=document.createElement("button");b.className="chip";b.textContent=it.label;b.setAttribute("aria-pressed",S[key]===it.id);b.onclick=()=>{S[key]=it.id;S.topic="";writeURL(true);render();if(key==="t"){syncSlider();loadGlobe();}};el.append(b);}}
async function render(){
  chips($("regions"),META.regions,"r");
  chips($("cats"),[{id:"all",label:"✦ All"}].concat(META.categories),"c");
  chips($("slices"),[{id:"now",label:"● Now"},{id:"1h",label:"−1h"},{id:"6h",label:"−6h"},{id:"24h",label:"−24h"}],"t");
  $("detail").innerHTML="";$("empty").hidden=true;
  if(S.q){
    const d=await(await fetch("/api/search?q="+encodeURIComponent(S.q))).json();
    $("meta").textContent=d.hits.length+" hit(s) for \\u201C"+S.q+"\\u201D across regions";
    draw(d.hits.map(h=>({...h,sub:h.region})));return;
  }
  const d=await(await fetch("/api/trends?region="+S.r+"&slice="+S.t)).json();
  let rows=d.trends||[]; if(S.c!=="all")rows=rows.filter(x=>x.cat===S.c);
  $("meta").textContent=(d.at?("Snapshot "+new Date(d.at).toLocaleString()):(d.note||""))+" · "+rows.length+" topics";
  draw(rows);
  if(S.topic) showTopic(S.topic);
}
function draw(rows){
  const list=$("list");list.innerHTML="";
  if(!rows.length){$("empty").hidden=false;$("empty").textContent="No topics here yet — snapshots accumulate hourly.";return;}
  const max=Math.max(...rows.map(r=>r.count||0),1);
  for(const r of rows){
    const li=document.createElement("li");
    li.innerHTML='<span class="rank">'+r.rank+'</span><span class="name"></span>'+(r.sub?'<span class="cat">'+r.sub+'</span>':'<span class="cat">'+r.cat+'</span>')+'<span class="count">'+fmt(r.count)+'</span>';
    li.querySelector(".name").textContent=r.name;li.title=r.name;
    li.onclick=()=>{S.topic=r.name;writeURL(true);showTopic(r.name);};
    list.append(li);
  }
}
async function showTopic(name){
  const d=await(await fetch("/api/topic?region="+S.r+"&name="+encodeURIComponent(name))).json();
  const pts=d.points.filter(p=>p.count!=null);const max=Math.max(...pts.map(p=>p.count),1);
  $("detail").innerHTML='<div class="detail"><b></b> <a target="_blank" rel="noopener" href="https://x.com/search?q='+encodeURIComponent(name)+'">Open on X ↗</a>'+
   (pts.length?pts.map(p=>'<div class="meta">'+new Date(p.at).toLocaleString()+' · #'+p.rank+' · '+fmt(p.count)+'</div><div class="bar"><i style="width:'+Math.round(p.count/max*100)+'%"></i></div>').join(""):'<div class="meta">Trend curve builds as hourly snapshots accumulate.</div>')+'</div>';
  $("detail").querySelector("b").textContent=name;
}
let deb;$("q").addEventListener("input",e=>{clearTimeout(deb);deb=setTimeout(()=>{S.q=e.target.value.trim();S.topic="";writeURL(false);render();},250);});
addEventListener("popstate",()=>{readURL();syncSlider();render();loadGlobe();});
/* ---- Globe hero: orthographic canvas Earth, drag-spin, glowing hotspots ---- */
const COORDS={"united-states":[39,-98],"canada":[56,-106],"united-kingdom":[54,-2],"japan":[37,138],"korea":[37,128],"singapore":[1.3,103.8],"malaysia":[4,102],"thailand":[15.8,101],"philippines":[13,122],"indonesia":[-2,118],"australia":[-25,134],"india":[21,78],"germany":[51,10],"france":[47,2],"brazil":[-10,-53]};
const cv=$("globe"),ctx=cv.getContext("2d");
let rotLon=-30,rotLat=18,vel=0.04,dragging=null,spots=[],projected=[];
function sizeCanvas(){const s=cv.clientWidth,d=Math.min(devicePixelRatio||1,2);cv.width=s*d;cv.height=s*d;}
function project(lat,lon){
  const la=lat*Math.PI/180,lo=(lon-rotLon)*Math.PI/180,phi=rotLat*Math.PI/180;
  const x=Math.cos(la)*Math.sin(lo);
  const y=Math.sin(la)*Math.cos(phi)-Math.cos(la)*Math.cos(lo)*Math.sin(phi);
  const z=Math.sin(la)*Math.sin(phi)+Math.cos(la)*Math.cos(lo)*Math.cos(phi);
  const R=cv.width/2-6;return{x:cv.width/2+x*R,y:cv.height/2-y*R,z,R};
}
function drawGlobe(){
  const W=cv.width,R=W/2-6,cx=W/2,cy=W/2;ctx.clearRect(0,0,W,W);
  const g=ctx.createRadialGradient(cx-R*.35,cy-R*.4,R*.1,cx,cy,R);
  g.addColorStop(0,"#1d3a52");g.addColorStop(.7,"#10222f");g.addColorStop(1,"#08131c");
  ctx.beginPath();ctx.arc(cx,cy,R,0,7);ctx.fillStyle=g;ctx.fill();
  ctx.strokeStyle="rgba(45,212,191,.55)";ctx.lineWidth=Math.max(1,W/400);ctx.stroke();
  ctx.strokeStyle="rgba(147,200,230,.16)";ctx.lineWidth=1;
  for(let lon=-180;lon<180;lon+=20){ctx.beginPath();let pen=false;
    for(let lat=-85;lat<=85;lat+=4){const p=project(lat,lon);if(p.z>0){pen?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y);pen=true;}else pen=false;}ctx.stroke();}
  for(let lat=-60;lat<=60;lat+=20){ctx.beginPath();let pen=false;
    for(let lon=-180;lon<=180;lon+=4){const p=project(lat,lon);if(p.z>0){pen?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y);pen=true;}else pen=false;}ctx.stroke();}
  projected=[];
  const maxT=Math.max(...spots.map(s=>Math.log10((s.total||0)+10)),1);
  for(const s of spots){const c=COORDS[s.region];if(!c)continue;const p=project(c[0],c[1]);if(p.z<=0.02)continue;
    const inten=Math.log10((s.total||0)+10)/maxT, rad=(4+11*inten)*(W/460);
    const pulse=1+0.18*Math.sin(Date.now()/420+s.region.length);
    const rg=ctx.createRadialGradient(p.x,p.y,0,p.x,p.y,rad*2.6*pulse);
    rg.addColorStop(0,"rgba(255,190,80,.95)");rg.addColorStop(.35,"rgba(255,120,60,.55)");rg.addColorStop(1,"rgba(255,90,40,0)");
    ctx.beginPath();ctx.arc(p.x,p.y,rad*2.6*pulse,0,7);ctx.fillStyle=rg;ctx.fill();
    ctx.beginPath();ctx.arc(p.x,p.y,Math.max(2.4,rad*.42),0,7);
    ctx.fillStyle=S.r===s.region?"#2dd4bf":"#ffd9a0";ctx.fill();
    if(S.r===s.region){ctx.strokeStyle="#2dd4bf";ctx.lineWidth=2;ctx.beginPath();ctx.arc(p.x,p.y,rad*.85,0,7);ctx.stroke();}
    projected.push({...p,region:s.region,top:s.top,label:s.label});
  }
  const sel=projected.find(p=>p.region===S.r);
  if(sel&&sel.top){ctx.font="600 "+Math.max(13,W/30)+"px system-ui";ctx.textAlign="center";
    const label=sel.top.length>26?sel.top.slice(0,25)+"…":sel.top;
    const tw=ctx.measureText(label).width+18;
    ctx.fillStyle="rgba(10,16,24,.88)";ctx.beginPath();ctx.roundRect(sel.x-tw/2,sel.y-44*(W/460)-18,tw,30,9);ctx.fill();
    ctx.fillStyle="#eef2f8";ctx.fillText(label,sel.x,sel.y-44*(W/460)+3);}
}
let rafOn=false;
function loop(){if(document.hidden){rafOn=false;return;}if(!dragging){rotLon+=vel;vel+=(0.035-vel)*0.01;}drawGlobe();requestAnimationFrame(loop);}
function startLoop(){if(!rafOn){rafOn=true;requestAnimationFrame(loop);}}
cv.addEventListener("pointerdown",e=>{dragging={x:e.clientX,y:e.clientY,moved:0};cv.setPointerCapture(e.pointerId);});
cv.addEventListener("pointermove",e=>{if(!dragging)return;const dx=e.clientX-dragging.x,dy=e.clientY-dragging.y;
  dragging.moved+=Math.abs(dx)+Math.abs(dy);rotLon-=dx*0.45;rotLat=Math.max(-65,Math.min(65,rotLat+dy*0.35));vel=-dx*0.02;dragging.x=e.clientX;dragging.y=e.clientY;});
cv.addEventListener("pointerup",e=>{const wasDrag=dragging&&dragging.moved>8;dragging=null;if(wasDrag)return;
  const rect=cv.getBoundingClientRect(),scale=cv.width/rect.width;
  const mx=(e.clientX-rect.left)*scale,my=(e.clientY-rect.top)*scale;
  let best=null,bd=1e9;for(const p of projected){const d=Math.hypot(p.x-mx,p.y-my);if(d<bd){bd=d;best=p;}}
  if(best&&bd<34*scale){S.r=best.region;S.topic="";writeURL(true);render();loadGlobe();}});
const SLICES=["now","1h","6h","24h"],SLICE_LABEL={now:"Now","1h":"−1h","6h":"−6h","24h":"−24h"};
async function loadGlobe(){try{const d=await(await fetch("/api/globe?slice="+S.t)).json();spots=d.spots||[];}catch(e){spots=[];}startLoop();}
$("timeSlider").addEventListener("input",e=>{S.t=SLICES[+e.target.value];$("timeLabel").textContent=SLICE_LABEL[S.t];writeURL(false);render();loadGlobe();});
function syncSlider(){$("timeSlider").value=Math.max(0,SLICES.indexOf(S.t));$("timeLabel").textContent=SLICE_LABEL[S.t]||"Now";}
addEventListener("resize",()=>{sizeCanvas();drawGlobe();});
(async()=>{readURL();syncSlider();sizeCanvas();META=await(await fetch("/api/regions")).json();render();loadGlobe();})();
</script></body></html>`;
