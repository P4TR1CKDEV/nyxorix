# Configures the Android toolchain environment for the current PowerShell session.
$sdk = Join-Path $env:LOCALAPPDATA "Android\Sdk"
$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk
$ndk = Get-ChildItem (Join-Path $sdk "ndk") -Directory | Sort-Object Name -Descending | Select-Object -First 1
if (-not $ndk) { throw "No Android NDK found in $sdk\ndk (install it with sdkmanager)." }
$env:NDK_HOME = $ndk.FullName
$llvmBin = Join-Path $ndk.FullName "toolchains\llvm\prebuilt\windows-x86_64\bin"
if (Test-Path $llvmBin) {
  $clang = Get-ChildItem $llvmBin -Filter "aarch64-linux-android24-clang.cmd" -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $clang) {
    $clang = Get-ChildItem $llvmBin -Filter "aarch64-linux-android*-clang.cmd" -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
  }
  if ($clang) {
    $env:CC_aarch64_linux_android = $clang.FullName
    $env:CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER = $clang.FullName
  }
  $ar = Join-Path $llvmBin "llvm-ar.exe"
  if (Test-Path $ar) { $env:AR_aarch64_linux_android = $ar }
}
$jdk = Get-ChildItem "C:\Program Files\Eclipse Adoptium" -Directory -Filter "jdk-21*" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($jdk) { $env:JAVA_HOME = $jdk.FullName }
Write-Host "ANDROID_HOME=$env:ANDROID_HOME`nNDK_HOME=$env:NDK_HOME`nJAVA_HOME=$env:JAVA_HOME"
