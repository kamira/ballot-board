# 連結預覽卡片

貼連結到 Discord、Facebook、LINE、X 時顯示的預覽，**只由 GitHub 產生**：
每次 push 到 `main`，部署流程（`.github/workflows/pages.yml`）會

| 產物 | 來源 |
|---|---|
| `og.png`（1200×630 預覽圖） | `og/card.html`，在 runner 上用 headless Chrome 截圖 |
| `s/<類別>/<縣市代碼>/[<選區>/]index.html` 分享頁 | `tools/build_share_pages.py`，只寫哪一屆、哪一種投票（例如「115年地方公職人員選舉｜臺南市長」） |

產物直接放進發布的網站，不進版控。本機只改網站內容與介面，不產生、也不 commit 卡片。

要重新部署（例如改了 `card.html` 以外的東西也想重產卡片）：

```powershell
gh workflow run pages.yml
```

Discord 會快取預覽：同一個連結貼過後不一定馬上更新；在網址後加參數（例如 `?v=2`）可強制重抓。
