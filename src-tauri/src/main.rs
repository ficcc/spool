// No console window in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // Started by Chrome/Edge for the extension: relay messages to the running app.
    if args.iter().any(|a| a.starts_with("chrome-extension://")) {
        app_lib::host::run();
        return;
    }
    // Used by the uninstaller.
    if args.iter().any(|a| a == "--unregister") {
        app_lib::register::unregister();
        return;
    }
    app_lib::run();
}
