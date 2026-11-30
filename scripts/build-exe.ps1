# Builds:
#   1. Nyxorix-Release\Nyxorix.exe          (ALL-IN-ONE single portable .exe — ZERO external DLLs, ZERO embedded secrets!)
#   2. Nyxorix-Release\Nyxorix_0.2.0_Setup.exe (Full Windows Setup installer with shortcuts, Add/Remove Programs & auto-upgrade!)
param([switch]$DebugBuild)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  # Build frontend for Desktop with ZERO embedded Supabase URLs/keys (fetched cleanly at runtime via /api/config)
  $prevUrl = $env:VITE_SUPABASE_URL
  $prevKey = $env:VITE_SUPABASE_ANON_KEY
  $env:VITE_SUPABASE_URL = ""
  $env:VITE_SUPABASE_ANON_KEY = ""
  try {
    npx vite build --mode desktop
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  } finally {
    $env:VITE_SUPABASE_URL = $prevUrl
    $env:VITE_SUPABASE_ANON_KEY = $prevKey
  }

  if ($DebugBuild) {
    cargo build --features tauri/custom-protocol --manifest-path src-tauri/Cargo.toml
    $profile = "debug"
  } else {
    cargo build --release --features tauri/custom-protocol --manifest-path src-tauri/Cargo.toml
    $profile = "release"
  }
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  $coreExe = Join-Path $root "src-tauri\target\$profile\spotcopy.exe"
  $wv2 = Get-ChildItem "src-tauri\target\$profile\build" -Recurse -Filter "WebView2Loader.dll" |
    Where-Object { $_.DirectoryName -like "*\x64" } | Select-Object -First 1
  if (-not $wv2) { throw "WebView2Loader.dll not found in build output" }

  # Compress core binary + WebView2Loader.dll into packager payload (so both outputs are 100% single-file .exe!)
  $payloadDir = Join-Path $root "src-tauri\packager\payload"
  New-Item -ItemType Directory -Force -Path $payloadDir | Out-Null

  function Compress-Gzip([string]$src, [string]$dst) {
    $in = [System.IO.File]::OpenRead($src)
    try {
      $out = [System.IO.File]::Create($dst)
      try {
        $gz = New-Object System.IO.Compression.GZipStream($out, [System.IO.Compression.CompressionLevel]::Optimal)
        try { $in.CopyTo($gz) } finally { $gz.Dispose() }
      } finally { $out.Dispose() }
    } finally { $in.Dispose() }
  }

  Write-Host "Compressing payload for single-file EXE & Setup installer..."
  Compress-Gzip $coreExe (Join-Path $payloadDir "app.exe.gz")
  Compress-Gzip $wv2.FullName (Join-Path $payloadDir "webview2.dll.gz")

  # Compile all-in-one single EXE + Windows Setup Installer
  cargo build --release --manifest-path src-tauri/packager/Cargo.toml
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  $relDir = Join-Path $root "Nyxorix-Release"
  New-Item -ItemType Directory -Force -Path $relDir | Out-Null

  $singleDest = Join-Path $relDir "Nyxorix.exe"
  $setupDest  = Join-Path $relDir "Nyxorix_0.2.0_Setup.exe"
  Copy-Item "src-tauri\packager\target\release\nyxorix-single.exe" $singleDest -Force
  Copy-Item "src-tauri\packager\target\release\nyxorix-setup.exe" $setupDest -Force

  # Clean up temporary payload directory
  Remove-Item $payloadDir -Recurse -Force -ErrorAction SilentlyContinue

  Write-Host ""
  Write-Host "Ready!"
  Write-Host "  All-in-one single EXE (no DLL needed): $singleDest"
  Write-Host "  Windows Setup Installer:               $setupDest"
} finally {
  Pop-Location
}
