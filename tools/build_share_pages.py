"""
產生分享頁 s/<view>/<縣市代碼>/[<選區>/]index.html。

網址 # 之後的部分不會送到伺服器，Discord 等連結預覽只看得到首頁的 meta。
所以每個開票結果各有一個小靜態頁：標題與描述只寫「哪一屆、哪一種投票」
（例如「115年地方公職人員選舉｜臺南市長」），瀏覽器開啟時立刻轉到 /#/<view>/<縣市>[/<選區>]。
內容不含候選人或票數，開票期間不需要更新；results.json 只用來列出有哪些選區。

    python tools/build_share_pages.py            # 從 data 分支讀最新 results.json
    python tools/build_share_pages.py path.json  # 從本機檔案讀

由 GitHub Actions（.github/workflows/share-cards.yml）在產生器或預覽圖原稿有改動時自動執行；
本機要更新也可以直接跑這支程式再 commit。
"""
from __future__ import annotations

import html
import json
import os
import shutil
import sys
import urllib.request
from pathlib import Path

SITE = "https://kamira.github.io/ballot-board/"
BASE_PATH = "/ballot-board/"
RESULTS_API = "https://api.github.com/repos/kamira/ballot-board/contents/results.json?ref=data"
RESULTS_RAW = "https://raw.githubusercontent.com/kamira/ballot-board/data/results.json"
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "s"

ELECTION = "115年地方公職人員選舉"  # 哪一屆
ELECTION_ALT = "2026 九合一"

# 哪一種投票：{縣市} 後面接的字
VIEW_LABEL = {
    "mayor": "長",
    "council:regional": "議員",
    "council:plain": "議員（平地原住民）",
    "council:mountain": "議員（山地原住民）",
}


def fetch_results() -> dict:
    """優先用 API（即時）；有 GITHUB_TOKEN 時帶上避免額度限制。失敗改用 raw。"""
    headers = {"Accept": "application/vnd.github.raw+json", "User-Agent": "ballot-board-share-pages"}
    if os.environ.get("GITHUB_TOKEN"):
        headers["Authorization"] = f"Bearer {os.environ['GITHUB_TOKEN']}"
    for url, h in ((RESULTS_API, headers), (RESULTS_RAW, {"User-Agent": headers["User-Agent"]})):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=30) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception as e:  # noqa: BLE001
            print("讀取失敗", url, e)
    raise SystemExit("無法取得 results.json")


def page(*, title: str, desc: str, url: str, target: str) -> str:
    e = lambda s: html.escape(s, quote=True)  # noqa: E731
    return f"""<!DOCTYPE html>
<html lang="zh-Hant-TW">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{e(title)}</title>
<meta name="description" content="{e(desc)}" />
<meta name="theme-color" content="#f5c542" />
<link rel="canonical" href="{e(url)}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="Ballot Board" />
<meta property="og:locale" content="zh_TW" />
<meta property="og:url" content="{e(url)}" />
<meta property="og:title" content="{e(title)}" />
<meta property="og:description" content="{e(desc)}" />
<meta property="og:image" content="{SITE}og.png" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="{e(title)}" />
<meta name="twitter:description" content="{e(desc)}" />
<meta name="twitter:image" content="{SITE}og.png" />
<meta http-equiv="refresh" content="0; url={e(target)}" />
<script>location.replace({json.dumps(target)});</script>
<style>body{{background:#0f1420;color:#e8ecf4;font-family:"Microsoft JhengHei",sans-serif;display:grid;place-items:center;height:100vh;margin:0}}a{{color:#f5c542}}</style>
</head>
<body><p>正在開啟 <a href="{e(target)}">{e(title)}</a>…</p></body>
</html>
"""


def target_of(view: str, county: str, district: int | None = None) -> str:
    from urllib.parse import quote
    parts = [view.replace(":", "-"), county] + ([str(district)] if district else [])
    return BASE_PATH + "#/" + "/".join(quote(p) for p in parts)


def main():
    if len(sys.argv) > 1:
        data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    else:
        data = fetch_results()

    if OUT.exists():
        shutil.rmtree(OUT)
    count = 0
    for view, by_county in data["views"].items():
        if view not in VIEW_LABEL:
            continue
        slug = view.replace(":", "-")
        for county, contests in by_county.items():
            code = contests[0]["id"].split("-")[1]
            race = f"{county}{VIEW_LABEL[view]}"
            title = f"{ELECTION}｜{race}"
            desc = f"{ELECTION_ALT}・{race} 開票結果"
            url = f"{SITE}s/{slug}/{code}/"
            dest = OUT / slug / code
            dest.mkdir(parents=True, exist_ok=True)
            (dest / "index.html").write_text(page(title=title, desc=desc, url=url, target=target_of(view, county)), encoding="utf-8")
            count += 1

            # 區域議員各選區
            if view == "council:regional" and len(contests) > 1:
                for i, c in enumerate(contests, start=1):
                    dcode = c["id"].split("-")[2]
                    durl = f"{url}{dcode}/"
                    drace = f"{race} {c['title']}"
                    dtitle = f"{ELECTION}｜{drace}"
                    ddesc = f"{ELECTION_ALT}・{drace} 開票結果"
                    ddest = dest / dcode
                    ddest.mkdir(parents=True, exist_ok=True)
                    (ddest / "index.html").write_text(
                        page(title=dtitle, desc=ddesc, url=durl, target=target_of(view, county, i)), encoding="utf-8")
                    count += 1
    print(f"產生 {count} 個分享頁於 {OUT.relative_to(ROOT)}/")


if __name__ == "__main__":
    main()
