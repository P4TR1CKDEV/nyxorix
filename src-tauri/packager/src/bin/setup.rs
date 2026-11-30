#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use flate2::read::GzDecoder;
use std::fs;
use std::io::Read;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

const APP_GZ: &[u8] = include_bytes!("../../payload/app.exe.gz");
const WV2_GZ: &[u8] = include_bytes!("../../payload/webview2.dll.gz");
const VERSION: &str = "0.2.0";
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, utype: u32) -> i32;
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn msg_box(title: &str, text: &str, flags: u32) -> i32 {
    unsafe { MessageBoxW(0, wide(text).as_ptr(), wide(title).as_ptr(), flags) }
}

fn gunzip(data: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut d = GzDecoder::new(data);
    let mut out = Vec::new();
    d.read_to_end(&mut out)?;
    Ok(out)
}

fn ps(script: &str) {
    let _ = Command::new("powershell")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

fn install(dir: &Path) -> Result<PathBuf, String> {
    // Gracefully stop any running Nyxorix instances so updates replace files cleanly
    let _ = Command::new("taskkill")
        .args(["/F", "/IM", "Nyxorix.exe"])
        .creation_flags(CREATE_NO_WINDOW)
        .status();
    let _ = Command::new("taskkill")
        .args(["/F", "/IM", "NyxorixCore.exe"])
        .creation_flags(CREATE_NO_WINDOW)
        .status();
    std::thread::sleep(std::time::Duration::from_millis(350));

    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let exe_path = dir.join("Nyxorix.exe");
    let dll_path = dir.join("WebView2Loader.dll");
    let uninst_path = dir.join("Uninstall-Nyxorix.ps1");

    let app_bytes = gunzip(APP_GZ).map_err(|e| e.to_string())?;
    let dll_bytes = gunzip(WV2_GZ).map_err(|e| e.to_string())?;
    fs::write(&exe_path, &app_bytes).map_err(|e| e.to_string())?;
    let _ = fs::write(&dll_path, &dll_bytes);

    let dir_str = dir.to_string_lossy().replace('\'', "''");
    let exe_str = exe_path.to_string_lossy().replace('\'', "''");

    // Write clean uninstaller script
    let uninst_script = format!(
        r#"Stop-Process -Name Nyxorix, NyxorixCore -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 400
Remove-Item "$env:USERPROFILE\Desktop\Nyxorix.lnk" -Force -ErrorAction SilentlyContinue
Remove-Item "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Nyxorix" -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Nyxorix" -Recurse -Force -ErrorAction SilentlyContinue
Start-Process cmd -ArgumentList '/c timeout /t 1 >nul & rmdir /s /q "{}"' -WindowStyle Hidden
"#,
        dir.to_string_lossy()
    );
    let _ = fs::write(&uninst_path, uninst_script);

    // Create Desktop shortcut, Start Menu shortcut, and Add/Remove Programs Uninstall entry
    let setup_ps = format!(
        r#"$w = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('Desktop')
$s1 = $w.CreateShortcut("$desktop\Nyxorix.lnk")
$s1.TargetPath = '{exe}'
$s1.WorkingDirectory = '{dir}'
$s1.Description = 'Nyxorix Music Player'
$s1.Save()

$sm = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Nyxorix"
New-Item -ItemType Directory -Force -Path $sm | Out-Null
$s2 = $w.CreateShortcut("$sm\Nyxorix.lnk")
$s2.TargetPath = '{exe}'
$s2.WorkingDirectory = '{dir}'
$s2.Description = 'Nyxorix Music Player'
$s2.Save()

$reg = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Nyxorix'
New-Item -Path $reg -Force | Out-Null
Set-ItemProperty -Path $reg -Name DisplayName -Value 'Nyxorix'
Set-ItemProperty -Path $reg -Name DisplayVersion -Value '{ver}'
Set-ItemProperty -Path $reg -Name Publisher -Value 'P4TR1CK'
Set-ItemProperty -Path $reg -Name DisplayIcon -Value '{exe}'
Set-ItemProperty -Path $reg -Name InstallLocation -Value '{dir}'
Set-ItemProperty -Path $reg -Name UninstallString -Value ('powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{dir}\Uninstall-Nyxorix.ps1"')
Set-ItemProperty -Path $reg -Name NoModify -Type DWord -Value 1
Set-ItemProperty -Path $reg -Name NoRepair -Type DWord -Value 1
"#,
        exe = exe_str,
        dir = dir_str,
        ver = VERSION
    );
    ps(&setup_ps);

    Ok(exe_path)
}

fn main() {
    let silent = std::env::args().any(|a| a.eq_ignore_ascii_case("/S") || a.eq_ignore_ascii_case("--silent"));
    let install_dir = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Programs")
        .join("Nyxorix");

    if !silent {
        // MB_OKCANCEL | MB_ICONINFORMATION = 0x41 (IDOK = 1)
        let prompt = format!(
            "Install Nyxorix v{}?\n\nInstall folder:\n{}\n\nThis will add Desktop & Start Menu shortcuts and keep all your existing playlists.\n\n© 2026 Nyxorix — Made with love by P4TR1CK",
            VERSION,
            install_dir.display()
        );
        if msg_box("Nyxorix Setup", &prompt, 0x00000041) != 1 {
            return;
        }
    }

    match install(&install_dir) {
        Ok(exe) => {
            let _ = Command::new(&exe).current_dir(&install_dir).spawn();
            if !silent {
                msg_box(
                    "Nyxorix Setup",
                    &format!("Nyxorix v{} was installed successfully and is now launching!", VERSION),
                    0x00000040,
                );
            }
        }
        Err(err) => {
            msg_box("Nyxorix Setup — Error", &format!("Installation failed:\n{}", err), 0x00000010);
        }
    }
}
