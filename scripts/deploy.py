#!/usr/bin/env python3
import sys, json, base64, urllib.request, urllib.error, uuid, pathlib
sys.path.insert(0,"/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response
ACCOUNT="f1868a071996e836eae6da2b65f37929"; ROOT=pathlib.Path(__file__).resolve().parent.parent
src=(ROOT/"src/worker.js").read_text()
og=base64.b64encode((ROOT/"public/og.png").read_bytes()).decode()
src=src.replace("__OG_B64__", og)
def req(method,path,body=None,ctype=None):
    r=urllib.request.Request("https://api.cloudflare.com"+path,data=body,method=method)
    r.add_header("User-Agent","muse-openx-deploy")
    if ctype: r.add_header("Content-Type",ctype)
    add_surrogate_to_request(r,"custom.cloudflare",allowed_hosts=["api.cloudflare.com"])
    try:
        with urllib.request.urlopen(r,timeout=120) as resp: return read_json_response(resp)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"HTTP {e.code} {method} {path}: {e.read()[:800]!r}")
boundary="----openx"+uuid.uuid4().hex
meta={"main_module":"worker.js","compatibility_date":"2026-12-01",
 "bindings":[{"type":"kv_namespace","name":"KV","namespace_id":"85f74e38b3d54a8a9f9bcd026cf3ec5a"},{"type":"d1","name":"DB","id":"142fc173-5a0d-4a1d-b715-cdb3e696b440"}]}
parts=[]
parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n{json.dumps(meta)}\r\n')
parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="worker.js"; filename="worker.js"\r\nContent-Type: application/javascript+module\r\n\r\n{src}\r\n')
parts.append(f'--{boundary}--\r\n')
body="".join(parts).encode()
print("upload:", req("PUT",f"/client/v4/accounts/{ACCOUNT}/workers/scripts/openx",body,f"multipart/form-data; boundary={boundary}")["success"])
print("subdomain:", req("POST",f"/client/v4/accounts/{ACCOUNT}/workers/scripts/openx/subdomain",json.dumps({"enabled":True}).encode(),"application/json")["success"])
print("schedules:", req("PUT",f"/client/v4/accounts/{ACCOUNT}/workers/scripts/openx/schedules",json.dumps([{"cron":"*/15 * * * *"}]).encode(),"application/json"))
