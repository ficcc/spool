//! Tells Chrome and Edge where Spool is, so the extension can talk to it. Done on
//! every start (per user, no admin rights), so moving or reinstalling the app just works.

use crate::util::data_dir;
use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

pub const HOST_NAME: &str = "com.streampulse.app";
/// The extension IDs allowed to talk to the app: the GitHub download (fixed by the `key` in its
/// manifest), then the store listings, whose IDs the stores assign on first upload.
pub const EXTENSION_IDS: &[&str] = &[
    "dbfballmknbkpfeikhfgegihmgffhcep", // the GitHub download and the Chrome Web Store (key.pem on first upload keeps this ID)
    "ebockjddjahakknieheamiklodghfdjn", // test builds before 1.0.0
    // "<edge add-ons id>",
];

const BROWSER_KEYS: [&str; 3] = [
    r"Software\Google\Chrome\NativeMessagingHosts",
    r"Software\Microsoft\Edge\NativeMessagingHosts",
    r"Software\BraveSoftware\Brave-Browser\NativeMessagingHosts",
];

pub fn register() -> anyhow::Result<()> {
    let exe = std::env::current_exe()?;
    let manifest_path = data_dir().join(format!("{HOST_NAME}.json"));
    let manifest = serde_json::json!({
        "name": HOST_NAME,
        "description": "Spool download manager",
        "path": exe.display().to_string(),
        "type": "stdio",
        "allowed_origins": EXTENSION_IDS.iter().map(|id| format!("chrome-extension://{id}/")).collect::<Vec<_>>(),
    });
    std::fs::write(&manifest_path, serde_json::to_vec_pretty(&manifest)?)?;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    for base in BROWSER_KEYS {
        let (key, _) = hkcu.create_subkey(format!(r"{base}\{HOST_NAME}"))?;
        key.set_value("", &manifest_path.display().to_string())?;
    }
    Ok(())
}

/// Used by the uninstaller: removes the browser registration and the start-with-Windows entry.
pub fn unregister() {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    for base in BROWSER_KEYS {
        let _ = hkcu.delete_subkey_all(format!(r"{base}\{HOST_NAME}"));
    }
    if let Ok(run) = hkcu.open_subkey_with_flags(r"Software\Microsoft\Windows\CurrentVersion\Run", winreg::enums::KEY_SET_VALUE) {
        let _ = run.delete_value("Spool");
        let _ = run.delete_value("StreamPulse"); // earlier builds, under the old name
    }
}
