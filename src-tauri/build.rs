fn main() {
    tauri_build::build();

    // On x86_64-pc-windows-gnu (WinLibs MinGW GCC), GCC's endfile spec links its own
    // `default-manifest.o`, which collides with Tauri's `libresource.a` manifest on bins
    // (`.rsrc merge failure: multiple non-default manifests`). Shadow `default-manifest.o`
    // via `-B<OUT_DIR>` with an empty object so Tauri's ComCtl32 v6 manifest links cleanly.
    let target = std::env::var("TARGET").unwrap_or_default();
    if target.ends_with("windows-gnu") {
        if let Ok(out_dir) = std::env::var("OUT_DIR") {
            let out = std::path::Path::new(&out_dir);
            let empty_c = out.join("empty_manifest.c");
            let empty_o = out.join("default-manifest.o");
            let _ = std::fs::write(&empty_c, "/* empty */\n");
            let ok = std::process::Command::new("gcc")
                .arg("-c")
                .arg(&empty_c)
                .arg("-o")
                .arg(&empty_o)
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            if ok {
                println!("cargo:rustc-link-arg=-B{out_dir}");
            }
        }
    }
}
