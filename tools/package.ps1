# Build a store-ready zip.
#
# Ships only what the extension needs at runtime. The test harness, the icon
# generator and the docs are excluded: a store reviewer reading eval.mjs would
# see a Node script that never runs in the browser, which invites questions and
# adds nothing.
#
# Run from the project root:  powershell -ExecutionPolicy Bypass -File tools/package.ps1

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content (Join-Path $root 'manifest.json') -Raw | ConvertFrom-Json
$version = $manifest.version
$name = ($manifest.name -replace '[^A-Za-z0-9]', '').ToLower()

$dist = Join-Path $root 'dist'
$stage = Join-Path $dist "stage-$version"
$zip = Join-Path $dist "$name-$version.zip"

# Runtime files only.
$include = @(
  'manifest.json',
  'background.js',
  'content.js',
  'content.css',
  'options.html',
  'options.js',
  'popup.html',
  'popup.js',
  'lib',
  'fonts',
  'icons'
)

if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
if (Test-Path $zip) { Remove-Item $zip -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null

foreach ($item in $include) {
  $src = Join-Path $root $item
  if (-not (Test-Path $src)) { throw "missing required file or folder: $item" }
  Copy-Item $src -Destination $stage -Recurse -Force
}

# Fail loudly rather than shipping a broken package.
$missing = @()
foreach ($size in 16, 32, 48, 128) {
  if (-not (Test-Path (Join-Path $stage "icons/icon$size.png"))) { $missing += "icon$size.png" }
}
if ($missing.Count -gt 0) { throw "missing icons: $($missing -join ', '). Run python tools/make-icons.py" }

$stray = Get-ChildItem $stage -Recurse -Include '*.mjs', '*.md', '*.py' -ErrorAction SilentlyContinue
if ($stray) { throw "dev files leaked into the package: $($stray.Name -join ', ')" }

Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal
Remove-Item $stage -Recurse -Force

$kb = [math]::Round((Get-Item $zip).Length / 1KB, 1)
Write-Host ""
Write-Host "Packaged $($manifest.name) $version"
Write-Host "  $zip"
Write-Host "  $kb KB"
Write-Host ""
Write-Host "Upload that zip to:"
Write-Host "  Chrome  https://chrome.google.com/webstore/devconsole"
Write-Host "  Edge    https://partner.microsoft.com/dashboard/microsoftedge"
