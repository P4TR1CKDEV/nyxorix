#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use flate2::read::GzDecoder;
use std::fs;
use std::io::Read;
use std::path::PathBuf;
use std::process::Command;

const APP_GZ: &[u8] = include_bytes!("../../payload/app.exe.gz");
const WV2_GZ: &[u8] = include_bytes!("../../payload/webview2.dll.gz");
const STAMP: &str = "0.1.0";

fn gunzip(data: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut d = GzDecoder::new(data);
    let mut out = Vec::new();
    d.read_to_end(&mut out)?;
    Ok(out)
}

fn main() {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Nyxorix")
        .join("runtime");

    let _ = fs::create_dir_all(&base);
    let exe_path = base.join("NyxorixCore.exe");
    let dll_path = base.join("WebView2Loader.dll");
    let stamp_path = base.join("version.stamp");
    let expected_stamp = format!("{}:{}:{}", STAMP, APP_GZ.len(), WV2_GZ.len());

    let needs_extract = !exe_path.exists()
        || !dll_path.exists()
        || fs::read_to_string(&stamp_path).unwrap_or_default().trim() != expected_stamp;

    if needs_extract {
        if let Ok(bytes) = gunzip(APP_GZ) {
            let tmp = base.join("NyxorixCore.exe.tmp");
            if fs::write(&tmp, &bytes).is_ok() {
                let _ = fs::rename(&tmp, &exe_path).or_else(|_| fs::write(&exe_path, &bytes));
            }
        }
        if !dll_path.exists() {
            if let Ok(bytes) = gunzip(WV2_GZ) {
                let _ = fs::write(&dll_path, &bytes);
            }
        }
        let _ = fs::write(&stamp_path, &expected_stamp);
    }

    let args: Vec<String> = std::env::args().skip(1).collect();
    let _ = Command::new(&exe_path).current_dir(&base).args(args).spawn();
}
