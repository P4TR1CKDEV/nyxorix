fn main() {
    println!("cargo:rerun-if-changed=payload/app.exe.gz");
    println!("cargo:rerun-if-changed=payload/webview2.dll.gz");
    println!("cargo:rerun-if-changed=../icons/icon.ico");

    // Compile Nyxorix icon resource into both single-file EXE and Setup EXE on Windows GNU
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let out_dir = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap());
        let icon = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap())
            .join("..")
            .join("icons")
            .join("icon.ico");
        if icon.exists() {
            let rc_path = out_dir.join("nyxorix_icon.rc");
            let res_path = out_dir.join("nyxorix_icon.o");
            let escaped = icon.to_string_lossy().replace('\\', "\\\\");
            std::fs::write(&rc_path, format!("1 ICON \"{}\"\n", escaped)).unwrap();
            let status = std::process::Command::new("windres")
                .args([rc_path.to_str().unwrap(), "-O", "coff", "-o", res_path.to_str().unwrap()])
                .status();
            if let Ok(s) = status {
                if s.success() {
                    println!("cargo:rustc-link-arg={}", res_path.display());
                }
            }
        }
    }
}
