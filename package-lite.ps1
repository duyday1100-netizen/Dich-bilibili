$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Parent = Split-Path -Parent $Root
$Stage = Join-Path $Parent "dist\hanviet-live-sub-lite"
$ZipPath = Join-Path $Parent "hanviet-live-sub-lite.zip"

if (Test-Path $Stage) { Remove-Item $Stage -Recurse -Force }
if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force }
New-Item -ItemType Directory -Force -Path $Stage | Out-Null

# 1. Copy extension files
$extItems = @(
  "manifest.json",
  "background.js",
  "content.css",
  "content.js",
  "offscreen.html",
  "offscreen.js",
  "page-hook.js",
  "popup.html",
  "popup.js",
  "icons",
  "shared"
)
foreach ($item in $extItems) {
  $src = Join-Path $Root $item
  $dst = Join-Path $Stage $item
  Copy-Item -Path $src -Destination $dst -Recurse -Force
}

# 2. Copy Sidecar Lite (OCR + Pinyin only, no .venv, models, or ASR/TTS bloat)
$sidecarDst = Join-Path $Stage "sidecar"
New-Item -ItemType Directory -Force -Path $sidecarDst | Out-Null
foreach ($pyFile in @("server.py", "ocr_engine.py", "pinyin_engine.py", "run.ps1")) {
  Copy-Item -Path (Join-Path $Root "sidecar\$pyFile") -Destination (Join-Path $sidecarDst $pyFile) -Force
}
Copy-Item -Path (Join-Path $Root "sidecar\requirements-lite.txt") -Destination (Join-Path $sidecarDst "requirements.txt") -Force
Copy-Item -Path (Join-Path $Root "sidecar\install-lite.ps1") -Destination (Join-Path $sidecarDst "install.ps1") -Force

# 3. Guide for friends
$guide = @"
HANVIET LIVESUB - HUONG DAN CAI DAT (3 DONG TRUNG - PINYIN - VIET)

Yeu cau may tinh: Windows + Chrome/Edge + Python 3.10+ (tai tai python.org, nho tick "Add Python to PATH").

BUOC 1: Cai dat Sidecar (chi lam 1 lan dau - neu chi xem video co CC san thi bo qua buoc nay!)
- Giai nen thu muc nay ra mot noi co dinh (vi du D:\hanviet-live-sub-lite).
- Mo PowerShell trong thu muc `sidecar` va chay:
  powershell -ExecutionPolicy Bypass -File .\install.ps1

BUOC 2: Bat Sidecar khi xem video Hardsub (chu cung tren video)
- Chay file `sidecar\run.ps1`:
  powershell -ExecutionPolicy Bypass -File .\run.ps1
- Thay dong "Listening on 127.0.0.1:8765" va "OCR ready: True | Pinyin ready: True" la duoc.

BUOC 3: Cai tien ich vao Chrome
- Mo tab moi, truy cap: chrome://extensions
- Bat "Che do danh cho nha phat trien" (Developer mode) o goc phai tren.
- Bam "Tai tien ich da giai nen" (Load unpacked) -> chon thu muc `hanviet-live-sub-lite`.

BUOC 4: Dan Gemini API Key va xem phim
- Bam bieu tuong HanViet LiveSub -> tab "Cai dat AI" -> dan Gemini API Key ca nhan (hoac de trong neu chi can Google Dich du phong).
- Video co san CC (YouTube / Bilibili CC): Bam "Dich Phu De Co San" -> tien ich tu tam dung nhip dau de dich nhanh doan dang xem roi chay muot, du phong Google Dich khi Gemini qua tai.
- Video Hardsub chu cung: Bat Sidecar -> chon the loai -> bam "Bat Doc Hardsub (OCR Chu Tren Video)".
"@
Set-Content -Path (Join-Path $Stage "HUONG_DAN_CAI_DAT.txt") -Value $guide -Encoding UTF8

# 4. Compress to zip
Compress-Archive -Path "$Stage\*" -DestinationPath $ZipPath -Force
$sizeKB = [math]::Round((Get-Item $ZipPath).Length / 1KB, 1)
Write-Host "Da dong goi xong: $ZipPath ($sizeKB KB)" -ForegroundColor Green
