"""
Ballot Board poller — 抓中選會開票網頁 (vote.cec.gov.tw/2026-local)，輸出 results.json，
並推送到本 repo 的 `data` 分支，GitHub Pages 前端再讀這個檔案。

只用 Python 標準函式庫。

    python poller/poller.py                 # 每 60 秒一輪，持續執行並推送
    python poller/poller.py --once --no-push  # 只跑一輪、不推送（測試用）

禮貌原則：固定 4 條連線、條件式請求 (ETag / Last-Modified)、每輪最少 60 秒。
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import datetime as dt
import html
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE = "https://vote.cec.gov.tw/2026-local"
PAGE = BASE + "/zh-TW/{prefix}/{serial}.html"
TREE = BASE + "/assets/def/tree-compiled.2026-local.min.json"
REF_BASE = "https://vote.cec.gov.tw/2026-ref"
REF_PAGE = REF_BASE + "/zh-TW/{prefix}/{serial}.html"
REF_TREE = REF_BASE + "/assets/def/tree-compiled.2026-ref.min.json"
UA = "ballot-board-poller/1.0 (+https://github.com/kamira/ballot-board)"

ROOT = Path(__file__).resolve().parent
OUT_DIR = ROOT / "out"
DATA_WORKTREE = ROOT / ".data-branch"
REPO = ROOT.parent

COUNCIL_PREFIX = {"regional": "T1", "plain": "T2", "mountain": "T3"}
# 縣市長的鄉鎮市區頁共 368 頁，分 4 批輪流抓：每個鄉鎮市區約 4 分鐘更新一次
TOWN_BATCHES = 4


def log(*a):
    print(dt.datetime.now().strftime("%H:%M:%S"), *a, flush=True)


# ---------------------------------------------------------------- HTTP
class Fetcher:
    """條件式請求快取：沒變的頁面回 304，直接用上一次的內容。"""

    def __init__(self, timeout=15, retries=2):
        self.timeout = timeout
        self.retries = retries
        self.cache: dict[str, tuple[str, str | None, str | None]] = {}
        self.lock = threading.Lock()
        self.stats = {"200": 0, "304": 0, "err": 0}

    def get(self, url: str) -> str | None:
        with self.lock:
            cached = self.cache.get(url)
        headers = {"User-Agent": UA, "Accept-Language": "zh-TW"}
        if cached:
            if cached[1]:
                headers["If-None-Match"] = cached[1]
            if cached[2]:
                headers["If-Modified-Since"] = cached[2]
        for attempt in range(self.retries + 1):
            try:
                req = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(req, timeout=self.timeout) as r:
                    body = r.read().decode("utf-8", "replace")
                    with self.lock:
                        self.cache[url] = (body, r.headers.get("ETag"), r.headers.get("Last-Modified"))
                        self.stats["200"] += 1
                    return body
            except urllib.error.HTTPError as e:
                if e.code == 304 and cached:
                    with self.lock:
                        self.stats["304"] += 1
                    return cached[0]
                if e.code == 404:
                    break
                err = e
            except Exception as e:  # noqa: BLE001 — 網路錯誤一律重試
                err = e
            time.sleep(1.5 * (attempt + 1))
        else:
            log("fetch failed", url, err)
        with self.lock:
            self.stats["err"] += 1
        return cached[0] if cached else None


# ---------------------------------------------------------------- 解析
TAG = re.compile(r"<[^>]+>")
ROW = re.compile(r"<tr[^>]*>(.*?)</tr>", re.S)
CELL = re.compile(r"<td[^>]*>(.*?)</td>", re.S)


def text(s: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(TAG.sub(" ", s))).strip()


def num(s: str) -> int:
    s = re.sub(r"[^\d]", "", s)
    return int(s) if s else 0


def table_rows(page: str) -> list[list[str]]:
    body = page[page.find("<tbody"):] if "<tbody" in page else page
    rows = []
    for r in ROW.findall(body):
        cells = [text(c) for c in CELL.findall(r)]
        if cells:
            rows.append(cells)
    return rows


def parse_candidates(page: str) -> dict:
    t = text(page)
    seats = re.search(r"應選人數:\s*(\d+)", t)
    women = re.search(r"婦女應當選名額:\s*(\d+)", t)
    st = re.search(r"已送投票所數/總投票所數:\s*(\d+)\s*/\s*(\d+)", t)
    upd = re.search(r"資料更新時間:\s*([\d/]+\s+[\d:]+)", t)
    cands = []
    for cells in table_rows(page):
        # 開完票後中選會會在最前面加一欄 electmark（◎ 當選、● 婦女保障當選，未當選為空白）
        off = 1 if len(cells) >= 7 and not cells[0].strip().isdigit() and cells[1].strip().isdigit() else 0
        if len(cells) < 6 + off or not cells[off].strip().isdigit():
            continue
        mark = cells[0] if off else " ".join(cells)
        cands.append({
            "no": int(cells[off]),
            "name": cells[off + 1].replace("◎", "").replace("●", "").strip(),
            "votes": num(cells[off + 3]),
            "party": cells[off + 5],
            "elected": "◎" in mark or "●" in mark,
            "womenQuota": "●" in mark,
        })
    return {
        "seats": int(seats.group(1)) if seats else 1,
        "womenQuota": int(women.group(1)) if women else 0,
        "stationsReported": int(st.group(1)) if st else 0,
        "stationsTotal": int(st.group(2)) if st else 0,
        "cecUpdated": upd.group(1) if upd else None,
        "candidates": cands,
    }


def parse_summary(page: str) -> dict[str, dict]:
    """選舉概況：{列名: {electors, issued, valid, invalid}}，僅含已完成投票所。"""
    out = {}
    for cells in table_rows(page):
        if len(cells) < 6:
            continue
        out[cells[0]] = {"electors": num(cells[1]), "issued": num(cells[2]),
                         "valid": num(cells[3]), "invalid": num(cells[4])}
    return out


NUM = r"([\d,]+)"


def parse_referendum(page: str) -> dict:
    """公投投票結果頁：同意/不同意、有效/無效/投票數、已完成投票所投票權人數、投票權人總數。"""
    t = text(page)
    def grab(pattern, n):
        m = re.search(pattern, t)
        return [num(x) for x in m.groups()] if m else [0] * n
    st = re.search(r"已送投票所數/總投票所數:\s*(\d+)\s*/\s*(\d+)", t)
    yes, no = grab(r"同意票數 不同意票數 " + NUM + " " + NUM, 2)
    valid, invalid, issued = grab(r"有效票數 無效票數 投票數 " + NUM + " " + NUM + " " + NUM, 3)
    (electors,) = grab(r"已完成投票所投票權人數 已完成投票所投票率% " + NUM, 1)
    (total,) = grab(r"投票權人總數 有效同意票數對投票權人總數百分比% " + NUM, 1)
    upd = re.search(r"資料更新時間:\s*([\d/]+\s+[\d:]+)", t)
    return {
        "stationsReported": int(st.group(1)) if st else 0,
        "stationsTotal": int(st.group(2)) if st else 0,
        "yes": yes, "no": no, "valid": valid, "invalid": invalid, "issued": issued,
        "electors": electors, "votersTotal": total,
        "cecUpdated": upd.group(1) if upd else None,
    }


def referendum_contest(cid: str, title: str, r: dict) -> dict:
    st_rep, st_tot = r["stationsReported"], r["stationsTotal"]
    done = st_tot > 0 and st_rep >= st_tot
    return {
        "id": cid, "title": title, "seats": 1, "womenQuota": 0,
        "stationsReported": st_rep, "stationsTotal": st_tot,
        "electorsReported": r["electors"], "votersTotal": r["votersTotal"],
        "issuedReported": r["issued"],
        "issuedTotal": r["issued"] if done else (round(r["issued"] * st_tot / st_rep) if st_rep else 0),
        "issuedTotalEstimated": not done,
        "validReported": r["valid"], "invalidReported": r["invalid"],
        "cecUpdated": r["cecUpdated"],
        "candidates": [
            {"no": 1, "name": "同意", "party": "Y", "votes": r["yes"], "elected": False},
            {"no": 2, "name": "不同意", "party": "N", "votes": r["no"], "elected": False},
        ],
    }


def load_referendums(fetcher: Fetcher) -> list[dict]:
    """[{key: 'r22', no: 22, prefix: 'F1', question: '...'}]；沒有公投時回傳空陣列。"""
    raw = fetcher.get(REF_TREE)
    if not raw:
        return []
    tree = json.loads(raw)
    cases = []
    for key in tree["_ROOT"]["next"]:
        node = tree[key]
        m = re.search(r"(\d+)", node.get("zh", ""))
        prefix = node.get("serial", {}).get("prefix")
        if not m or not prefix:
            continue
        qpage = fetcher.get(f"{REF_BASE}/zh-TW/{prefix}/question.html") or ""
        q = text(qpage)
        q = q.split("主文", 1)[-1].strip() if "主文" in q else ""
        cases.append({"key": f"r{m.group(1)}", "no": int(m.group(1)), "prefix": prefix, "question": q})
    return cases


# ---------------------------------------------------------------- 樹狀選單
def load_structure(fetcher: Fetcher) -> list[dict]:
    tree = json.loads(fetcher.get(TREE))
    counties = []
    for key in tree["_AREAROOT"]["next"]:
        node = tree[key]
        c = {"code": node["serial"]["c"], "name": node["zh"], "districts": [], "towns": []}
        for tkey in node.get("next", []):
            t = tree.get(tkey)
            if isinstance(t, list) and t[0] in (0, 1):
                c["towns"].append({"code": t[1], "name": t[2]})
        for ov in node.get("overrides", []):
            if ov.get("conditions", {}).get("ancestors") == ["qbd0"]:
                for dkey in ov["mutations"]["next"]:
                    d = tree[dkey]
                    if d[0] == 3:
                        c["districts"].append({"type": "regional", "num": d[1], "code": d[2]})
                    elif d[0] == 4:
                        kind = {"rbd0": "plain", "sbd0": "mountain"}.get(d[3])
                        if kind:
                            c["districts"].append({"type": kind, "num": d[1], "code": d[2]})
        counties.append(c)
    return counties


def serial(county: str, district: str = "00", town: str = "000") -> str:
    return f"{county}{district}{town}0000000"


# ---------------------------------------------------------------- 組合
def contest(cid: str, title: str, parsed: dict, summary: dict | None) -> dict:
    st_rep, st_tot = parsed["stationsReported"], parsed["stationsTotal"]
    issued = summary["issued"] if summary else 0
    done = st_tot > 0 and st_rep >= st_tot
    # 全部投開票所總領票數：開完票前以已開投開票所的比例外推（推估值）
    issued_total = issued if done else (round(issued * st_tot / st_rep) if st_rep else 0)
    return {
        "id": cid, "title": title,
        "seats": parsed["seats"], "womenQuota": parsed["womenQuota"],
        "stationsReported": st_rep, "stationsTotal": st_tot,
        "electorsReported": summary["electors"] if summary else 0,
        "issuedReported": issued, "issuedTotal": issued_total, "issuedTotalEstimated": not done,
        "validReported": summary["valid"] if summary else 0,
        "invalidReported": summary["invalid"] if summary else 0,
        "cecUpdated": parsed["cecUpdated"],
        "candidates": parsed["candidates"],
    }


def district_label(d: dict) -> str:
    suffix = {"plain": "(平地原住民)", "mountain": "(山地原住民)"}.get(d["type"], "")
    return f"第{d['num']}選舉區{suffix}"


def town_results(c: dict, town_pages: dict, summary_rows: dict, cand_nos: list[int]) -> dict:
    """{鄉鎮市區: {st:[已送,總數], iss:領票數, v:[依號次排列的得票]}}"""
    out = {}
    for t in c["towns"]:
        page = town_pages.get((c["code"], t["code"]))
        if not page:
            continue
        parsed = parse_candidates(page)
        votes = {k["no"]: k["votes"] for k in parsed["candidates"]}
        row = summary_rows.get(t["name"], {})
        out[t["name"]] = {
            "st": [parsed["stationsReported"], parsed["stationsTotal"]],
            "iss": row.get("issued", 0),
            "v": [votes.get(no, 0) for no in cand_nos],
        }
    return out


TOWN_PAGES: dict = {}  # 上一次抓到的鄉鎮市區頁，沒輪到的批次沿用


def poll_once(fetcher: Fetcher, counties: list[dict], workers: int, cycle: int = 0,
              referendums: list[dict] | None = None) -> dict:
    referendums = referendums or []
    jobs = {}
    for r in referendums:
        for c in counties:
            jobs[("REF", r["key"], c["code"])] = REF_PAGE.format(prefix=r["prefix"], serial=serial(c["code"]))
    all_towns = [(c["code"], t["code"]) for c in counties for t in c["towns"]]
    for i, (cc, tc) in enumerate(all_towns):
        if cycle == 0 or i % TOWN_BATCHES == cycle % TOWN_BATCHES:
            jobs[("TCT", cc, tc)] = PAGE.format(prefix="TC", serial=serial(cc, town=tc))
    for c in counties:
        jobs[("TC", c["code"])] = PAGE.format(prefix="TC", serial=serial(c["code"]))
        jobs[("SC", c["code"])] = PAGE.format(prefix="SC", serial=serial(c["code"]))
        if c["districts"]:
            jobs[("ST", c["code"])] = PAGE.format(prefix="ST", serial=serial(c["code"]))
        for d in c["districts"]:
            p = COUNCIL_PREFIX[d["type"]]
            jobs[(p, c["code"], d["code"])] = PAGE.format(prefix=p, serial=serial(c["code"], d["code"]))

    pages: dict = {}
    with cf.ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(fetcher.get, url): key for key, url in jobs.items()}
        for f in cf.as_completed(futs):
            pages[futs[f]] = f.result()
    for key, body in pages.items():
        if key[0] == "TCT" and body:
            TOWN_PAGES[key[1:]] = body

    views: dict[str, dict] = {"mayor": {}, "council:regional": {}, "council:plain": {}, "council:mountain": {}}
    for c in counties:
        name, code = c["name"], c["code"]
        tc, sc = pages.get(("TC", code)), pages.get(("SC", code))
        if tc:
            rows = parse_summary(sc) if sc else {}
            mayor = contest(f"TC-{code}", f"{name}長", parse_candidates(tc), rows.get("總計"))
            mayor["towns"] = town_results(c, TOWN_PAGES, rows, [k["no"] for k in mayor["candidates"]])
            views["mayor"][name] = [mayor]
        st = parse_summary(pages[("ST", code)]) if pages.get(("ST", code)) else {}
        for d in c["districts"]:
            page = pages.get((COUNCIL_PREFIX[d["type"]], code, d["code"]))
            if not page:
                continue
            label = district_label(d)
            title = f"第{str(d['num']).zfill(2)}選區" if d["type"] == "regional" else label
            views[f"council:{d['type']}"].setdefault(name, []).append(
                contest(f"{COUNCIL_PREFIX[d['type']]}-{code}-{d['code']}", title, parse_candidates(page), st.get(label)))

    for r in referendums:
        view = views.setdefault(f"referendum:{r['key']}", {})
        for c in counties:
            page = pages.get(("REF", r["key"], c["code"]))
            if page:
                view[c["name"]] = [referendum_contest(f"{r['prefix']}-{c['code']}", f"第{r['no']}案", parse_referendum(page))]

    return {
        "schema": 1,
        "referendums": {r["key"]: {"no": r["no"], "question": r["question"]} for r in referendums},
        "election": "2026-local",
        "source": BASE,
        "fetchedAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "views": views,
    }


# ---------------------------------------------------------------- 發布到 data 分支
def git(*args, cwd=REPO, check=True):
    return subprocess.run(["git", *args], cwd=cwd, check=check, capture_output=True, text=True)


def ensure_worktree():
    if (DATA_WORKTREE / ".git").exists():
        return
    remote = git("ls-remote", "--heads", "origin", "data").stdout.strip()
    if remote:
        git("fetch", "origin", "data")
        git("worktree", "add", "-f", str(DATA_WORKTREE), "data")
    else:
        git("worktree", "add", "--detach", str(DATA_WORKTREE))
        git("checkout", "--orphan", "data", cwd=DATA_WORKTREE)
        git("rm", "-rf", "--quiet", ".", cwd=DATA_WORKTREE, check=False)


def publish(payload_path: Path):
    ensure_worktree()
    target = DATA_WORKTREE / "results.json"
    target.write_bytes(payload_path.read_bytes())
    git("add", "results.json", cwd=DATA_WORKTREE)
    if not git("status", "--porcelain", cwd=DATA_WORKTREE).stdout.strip():
        return False
    # 只保留一個 commit，避免分支歷史無限長大
    has_head = git("rev-parse", "--verify", "HEAD", cwd=DATA_WORKTREE, check=False).returncode == 0
    msg = "results " + dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    if has_head:
        git("commit", "--amend", "-q", "-m", msg, cwd=DATA_WORKTREE)
    else:
        git("commit", "-q", "-m", msg, cwd=DATA_WORKTREE)
    git("push", "-q", "-f", "origin", "data", cwd=DATA_WORKTREE)
    return True


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--interval", type=int, default=60, help="每輪間隔秒數（最少 60）")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--no-push", action="store_true")
    ap.add_argument("--max-minutes", type=float, default=0,
                    help="執行這麼多分鐘後結束（GitHub Actions 單一 job 上限 6 小時）")
    args = ap.parse_args()
    interval = max(60, args.interval)

    OUT_DIR.mkdir(exist_ok=True)
    fetcher = Fetcher()
    counties = load_structure(fetcher)
    referendums = load_referendums(fetcher)
    log("公投：", ", ".join(f"第{r['no']}案" for r in referendums) or "無")
    log(f"結構：{len(counties)} 縣市，{sum(len(c['districts']) for c in counties)} 個議員選區，"
        f"{sum(len(c['towns']) for c in counties)} 個鄉鎮市區")

    started = time.time()
    cycle = 0
    while True:
        t0 = time.time()
        fetcher.stats = {"200": 0, "304": 0, "err": 0}
        try:
            payload = poll_once(fetcher, counties, args.workers, cycle, referendums)
            cycle += 1
            out = OUT_DIR / "results.json"
            tmp = out.with_suffix(".tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            os.replace(tmp, out)
            mayors = payload["views"]["mayor"].values()
            rep = sum(c[0]["stationsReported"] for c in mayors)
            tot = sum(c[0]["stationsTotal"] for c in mayors)
            pushed = False if args.no_push else publish(out)
            log(f"輪詢完成 {time.time() - t0:.1f}s · {fetcher.stats} · 縣市長投開票所 {rep}/{tot}"
                f"{' · 已推送' if pushed else ''}")
        except Exception as e:  # noqa: BLE001 — 單輪失敗不中斷，下一輪重試
            log("本輪失敗：", repr(e))
        if args.once:
            break
        if args.max_minutes and time.time() - started > args.max_minutes * 60:
            log("到達執行時間上限，結束")
            break
        time.sleep(max(5, interval - (time.time() - t0)))


if __name__ == "__main__":
    sys.exit(main())
