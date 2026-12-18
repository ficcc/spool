//! Tells Chrome, Edge, Brave and Chromium where Spool is, so the extension can talk to it. Done on
//! every start (per user, no admin rights), so moving or reinstalling the app just works.
//!
//! Windows: a manifest file in the data folder, and a registry key per browser pointing at it.
//! macOS and Linux: the manifest itself, written into each browser's NativeMessagingHosts folder.

use crate::util::{data_dir, self_exe};
#[cfg(unix)]
use std::path::PathBuf;

pub const HOST_NAME: &str = "com.streampulse.app";
/// The extension IDs allowed to talk to the app: the GitHub download (fixed by the `key` in its
/// manifest), then the store listings, whose IDs the stores assign on first upload.
pub const EXTENSION_IDS: &[&str] = &[
    "dbfballmknbkpfeikhfgegihmgffhcep", // the GitHub download and the Chrome Web Store (key.pem on first upload keeps this ID)
    "ebockjddjahakknieheamiklodghfdjn", // test builds before 1.0.0
    // "<edge add-ons id>",
];

fn manifest() -> anyhow::Result<Vec<u8>> {
    let exe = self_exe()?;
    let manifest = serde_json::json!({
        "name": HOST_NAME,
        "description": "Spool download manager",
        "path": exe.display().to_string(),
        "type": "stdio",
        "allowed_origins": EXTENSION_IDS.iter().map(|id| format!("chrome-extension://{id}/")).collect::<Vec<_>>(),
    });
    Ok(serde_json::to_vec_pretty(&manifest)?)
}

// ---------- Windows ----------

#[cfg(windows)]
const BROWSER_KEYS: [&str; 3] = [
    r"Software\Google\Chrome\NativeMessagingHosts",
    r"Software\Microsoft\Edge\NativeMessagingHosts",
    r"Software\BraveSoftware\Brave-Browser\NativeMessagingHosts",
];

#[cfg(windows)]
pub fn register() -> anyhow::Result<()> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let manifest_path = data_dir().join(format!("{HOST_NAME}.json"));
    std::fs::write(&manifest_path, manifest()?)?;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    for base in BROWSER_KEYS {
        let (key, _) = hkcu.create_subkey(format!(r"{base}\{HOST_NAME}"))?;
        key.set_value("", &manifest_path.display().to_string())?;
    }
    // A .torrent opened from Explorer: Spool starts the torrent's download.
    let exe = self_exe()?;
    let prog = r"Software\Classes\Spool.torrent";
    let (pid, _) = hkcu.create_subkey(prog)?;
    pid.set_value("", &"Spool torrent")?;
    let (cmd, _) = hkcu.create_subkey(format!(r"{prog}\shell\open\command"))?;
    cmd.set_value("", &format!("\"{}\" \"%1\"", exe.display()))?;
    let (icon, _) = hkcu.create_subkey(format!(r"{prog}\DefaultIcon"))?;
    icon.set_value("", &format!("\"{}\",0", exe.display()))?;
    let (ext, _) = hkcu.create_subkey(r"Software\Classes\.torrent")?;
    ext.set_value("", &"Spool.torrent")?;
    Ok(())
}

/// Used by the uninstaller: removes the browser registration and the start-with-Windows entry.
#[cfg(windows)]
pub fn unregister() {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    for base in BROWSER_KEYS {
        let _ = hkcu.delete_subkey_all(format!(r"{base}\{HOST_NAME}"));
    }
    let _ = hkcu.delete_subkey_all(r"Software\Classes\Spool.torrent");
    // Only clear the .torrent default if it still points at us.
    let ours = hkcu
        .open_subkey(r"Software\Classes\.torrent")
        .ok()
        .and_then(|k| k.get_value::<String, _>("").ok())
        .map(|v| v == "Spool.torrent")
        .unwrap_or(false);
    if ours {
        if let Ok(ext) = hkcu.open_subkey_with_flags(r"Software\Classes\.torrent", winreg::enums::KEY_SET_VALUE) {
            let _ = ext.delete_value("");
        }
    }
    if let Ok(run) = hkcu.open_subkey_with_flags(r"Software\Microsoft\Windows\CurrentVersion\Run", winreg::enums::KEY_SET_VALUE) {
        let _ = run.delete_value("Spool");
        let _ = run.delete_value("StreamPulse"); // earlier builds, under the old name
    }
}

// ---------- macOS and Linux ----------

/// Each browser's own settings folder (it exists once the browser has been run).
#[cfg(unix)]
fn browser_dirs() -> Vec<PathBuf> {
    let Some(home) = dirs::home_dir() else { return vec![] };
    #[cfg(target_os = "macos")]
    let (base, names) = (
        home.join("Library").join("Application Support"),
        ["Google/Chrome", "Chromium", "Microsoft Edge", "BraveSoftware/Brave-Browser"],
    );
    #[cfg(not(target_os = "macos"))]
    let (base, names) = (
        std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| home.join(".config")),
        ["google-chrome", "chromium", "microsoft-edge", "BraveSoftware/Brave-Browser"],
    );
    names.iter().map(|n| base.join(n)).collect()
}

#[cfg(unix)]
pub fn register() -> anyhow::Result<()> {
    let body = manifest()?;
    // Also kept in the data folder, like on Windows, so it is easy to find.
    let _ = std::fs::write(data_dir().join(format!("{HOST_NAME}.json")), &body);
    let mut last_err = None;
    for browser in browser_dirs().into_iter().filter(|d| d.is_dir()) {
        let hosts = browser.join("NativeMessagingHosts");
        let written = std::fs::create_dir_all(&hosts).and_then(|_| std::fs::write(hosts.join(format!("{HOST_NAME}.json")), &body));
        if let Err(e) = written {
            last_err = Some(anyhow::anyhow!("{}: {e}", hosts.display()));
        }
    }
    match last_err {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

/// Removes the browser registration and the start-at-login entry (`Spool --unregister`).
#[cfg(unix)]
pub fn unregister() {
    for browser in browser_dirs() {
        let _ = std::fs::remove_file(browser.join("NativeMessagingHosts").join(format!("{HOST_NAME}.json")));
    }
    crate::settings::set_run_at_login(false);
}
