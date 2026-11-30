# Build a release APK (add -Debug for a debug build, -Run to run on a connected device).
param([switch]$Debug, [switch]$Run)
. "$PSScriptRoot\android-env.ps1"
if ($Run) { npx tauri android dev }
elseif ($Debug) { npx tauri android build --debug --apk }
else { npx tauri android build --apk }
