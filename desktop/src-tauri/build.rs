use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-changed=app.rc");
        println!("cargo:rerun-if-changed=icons/icon.ico");
        let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR not set"));
        let res_path = out_dir.join("app.res");
        let status = Command::new("windres")
            .args(["-i", "app.rc", "-O", "coff", "-o"])
            .arg(&res_path)
            .status()
            .expect("failed to execute windres");
        assert!(status.success(), "windres failed compiling app.rc");
        println!("cargo:rustc-link-arg={}", res_path.display());
    }
}
