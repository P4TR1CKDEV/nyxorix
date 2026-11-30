# Builds and runs the Rust unit test suite on Windows (providing WebView2Loader.dll + ComCtl32 v6 manifest).
cargo test --no-run --lib --manifest-path "$PSScriptRoot\..\src-tauri\Cargo.toml"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$exe = Get-ChildItem "$PSScriptRoot\..\src-tauri\target\debug" -Recurse -Filter "spotcopy_lib-*.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
$wv2 = Get-ChildItem "$PSScriptRoot\..\src-tauri\target\debug\build" -Recurse -Filter "WebView2Loader.dll" | Where-Object { $_.DirectoryName -like "*\x64" } | Select-Object -First 1
if ($wv2) { Copy-Item $wv2.FullName (Join-Path $exe.DirectoryName "WebView2Loader.dll") -Force }
$manifest = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0"><dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/></dependentAssembly></dependency></assembly>'
Set-Content -Path "$($exe.FullName).manifest" -Value $manifest -Encoding UTF8
& $exe.FullName @args
exit $LASTEXITCODE
