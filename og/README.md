# 連結預覽卡片

貼連結到 Discord、Facebook、LINE、X 時顯示的預覽，由 GitHub Actions 自動產生
（`.github/workflows/share-cards.yml`）；本機改了也可以直接跑 `python tools/build_share_pages.py` 再 commit：

| 產物 | 來源 | 何時重建 |
|---|---|---|
| `og.png`（1200×630 預覽圖） | `og/card.html`，在 runner 上用 headless Chrome 截圖 | `card.html` 或 workflow 有改動時、手動觸發時 |
| `s/<類別>/<縣市代碼>/[<選區>/]index.html` 分享頁 | `tools/build_share_pages.py` 讀 data 分支的 `results.json` | 產生器有改動時（只寫哪一屆、哪一種投票，例如「115年地方公職人員選舉｜臺南市長」，開票期間不需更新） |

要立刻重建：Actions → Build share cards → Run workflow，或

```powershell
gh workflow run share-cards.yml
```

Discord 會快取預覽：同一個連結貼過後，描述不一定馬上更新；在網址後加參數（例如 `?v=2`）可強制重抓。
