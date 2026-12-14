fn main() {
    tauri_build::build();

    // ort's bundled ONNX Runtime calls ___isPlatformVersionAtLeast from its
    // CoreML objects. Release LTO drops std's definition of that symbol, so
    // the final macOS link fails unless clang's compiler runtime is linked
    // explicitly (pykeio/ort#681). The archive contributes members only for
    // symbols that are still undefined, so other builds are unaffected.
    #[cfg(target_os = "macos")]
    link_clang_runtime();
}

#[cfg(target_os = "macos")]
fn link_clang_runtime() {
    let clang = std::env::var("CC").unwrap_or_else(|_| "clang".to_string());
    let output = match std::process::Command::new(&clang)
        .arg("-print-resource-dir")
        .output()
    {
        Ok(output) if output.status.success() => output,
        _ => return,
    };
    let resource_dir = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let darwin_lib = std::path::Path::new(&resource_dir)
        .join("lib")
        .join("darwin");
    if darwin_lib.join("libclang_rt.osx.a").is_file() {
        println!("cargo:rustc-link-search=native={}", darwin_lib.display());
        println!("cargo:rustc-link-lib=static=clang_rt.osx");
    }
}
