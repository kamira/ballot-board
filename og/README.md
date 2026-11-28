# 連結預覽卡片

貼連結到 Discord、Facebook、LINE、X 時顯示的預覽，全部由 GitHub Actions 自動產生
（`.github/workflows/share-cards.yml`），不需要手動跑：

| 產物 | 來源 | 何時重建 |
|---|---|---|
| `og.png`（1200×630 預覽圖） | `og/card.html`，在 runner 上用 headless Chrome 截圖 | `card.html` 或 workflow 有改動時、手動觸發時 |
| `s/<類別>/<縣市代碼>/[<選區>/]index.html` 分享頁 | `tools/build_share_pages.py` 讀 data 分支的 `results.json` | 選舉夜每 10 分鐘（描述含開票進度與領先者）、平時每天一次、產生器有改動時 |

要立刻重建：Actions → Build share cards → Run workflow，或

```powershell
gh workflow run share-cards.yml
```

Discord 會快取預覽：同一個連結貼過後，描述不一定馬上更新；在網址後加參數（例如 `?v=2`）可強制重抓。
