# 社群預覽圖

`og.png`（1200×630）是 Discord、Facebook、LINE、X 等貼上連結時顯示的預覽圖，原稿是 `og/card.html`。

修改 `card.html` 後，在 repo 根目錄用 PowerShell 重新產生：

```powershell
$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
$root = (Get-Location).Path
Start-Process -FilePath $edge -Wait -ArgumentList @("--headless=new","--disable-gpu","--hide-scrollbars","--force-device-scale-factor=1","--window-size=1200,630","--virtual-time-budget=10000","--user-data-dir=$env:TEMP\bb-edge-profile","--screenshot=$root\og.png","file:///$($root -replace '\\','/')/og/card.html")
```

Discord 會快取預覽：已貼過的連結要在網址後加參數（例如 `?v=2`）才會重新抓。
