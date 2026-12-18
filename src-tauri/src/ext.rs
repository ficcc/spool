//! The link to the browser extension. Chrome/Edge start "Spool chrome-extension://…"
//! as a native-messaging host (see host.rs); that small process connects to this app and
//! relays JSON messages both ways, one per line. The connection is a named pipe on Windows and
//! a Unix domain socket in the app's data folder on macOS and Linux.

use crate::core::{self, StartRequest};
use crate::jobs::Status;
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

/// STREAMPULSE_PIPE gives a test copy its own channel, so the person's browser never joins it.
fn channel() -> String {
    std::env::var("STREAMPULSE_PIPE").unwrap_or_else(|_| "streampulse".into())
}

#[cfg(windows)]
pub fn pipe_name() -> String {
    let user = std::env::var("USERNAME").unwrap_or_else(|_| "user".into());
    let safe: String = user.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    format!(r"\\.\pipe\{}-{safe}", channel())
}

/// The socket lives in the person's own data folder, so it is theirs alone.
#[cfg(unix)]
pub fn pipe_name() -> String {
    let safe: String = channel().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
    crate::util::data_dir().join(format!("{safe}.sock")).display().to_string()
}

#[derive(Default)]
pub struct ExtHub {
    clients: Mutex<Vec<UnboundedSender<String>>>,
    tabs: Mutex<Option<Value>>,
    /// what the extension said about itself in its last hello (version, how it was added)
    info: Mutex<Option<Value>>,
}

impl ExtHub {
    pub fn broadcast(&self, msg: &Value) {
        let line = msg.to_string();
        self.clients.lock().unwrap().retain(|tx| tx.send(line.clone()).is_ok());
    }

    pub fn connected(&self) -> bool {
        let mut clients = self.clients.lock().unwrap();
        clients.retain(|tx| !tx.is_closed());
        !clients.is_empty()
    }

    pub fn tabs(&self) -> Option<Value> {
        self.tabs.lock().unwrap().clone()
    }

    pub fn info(&self) -> Option<Value> {
        self.info.lock().unwrap().clone()
    }
}

#[cfg(windows)]
pub fn spawn_server() {
    use tokio::net::windows::named_pipe::ServerOptions;
    tauri::async_runtime::spawn(async move {
        let name = pipe_name();
        let mut first = true;
        loop {
            let server = match ServerOptions::new().first_pipe_instance(first).reject_remote_clients(true).create(&name) {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("pipe: {e}");
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
            };
            first = false;
            if server.connect().await.is_err() {
                continue;
            }
            tauri::async_runtime::spawn(handle_client(server));
        }
    });
}

#[cfg(unix)]
pub fn spawn_server() {
    use std::os::unix::fs::PermissionsExt;
    tauri::async_runtime::spawn(async move {
        let path = std::path::PathBuf::from(pipe_name());
        let listener = loop {
            // A socket file left by an earlier run that did not quit cleanly; only one copy of
            // the app runs per channel, so it is safe to replace.
            let _ = std::fs::remove_file(&path);
            match tokio::net::UnixListener::bind(&path) {
                Ok(l) => break l,
                Err(e) => {
                    eprintln!("socket: {e}");
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                }
            }
        };
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    tauri::async_runtime::spawn(handle_client(stream));
                }
                Err(e) => {
                    eprintln!("socket: {e}");
                    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                }
            }
        }
    });
}

async fn handle_client<S: AsyncRead + AsyncWrite + Send + 'static>(pipe: S) {
    let c = core::core().clone();
    let (reader, mut writer) = tokio::io::split(pipe);
    let (tx, mut rx) = unbounded_channel::<String>();
    c.hub.clients.lock().unwrap().push(tx.clone());
    let _ = c.app.emit("ext", json!({ "connected": true }));

    let writer_task = tauri::async_runtime::spawn(async move {
        while let Some(line) = rx.recv().await {
            if writer.write_all(line.as_bytes()).await.is_err() || writer.write_all(b"\n").await.is_err() {
                break;
            }
            let _ = writer.flush().await;
        }
    });

    let send = |v: Value| {
        let _ = tx.send(v.to_string());
    };
    let mut lines = BufReader::new(reader).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
        let kind = msg.get("type").and_then(Value::as_str).unwrap_or("");
        let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
        let job_id = msg.get("jobId").and_then(Value::as_str).unwrap_or("").to_string();
        match kind {
            "hello" | "ping" => {
                if kind == "hello" {
                    let info = json!({
                        "version": msg.get("version").and_then(Value::as_str).unwrap_or(""),
                        "installType": msg.get("installType").and_then(Value::as_str).unwrap_or(""),
                    });
                    *c.hub.info.lock().unwrap() = Some(info.clone());
                    let _ = c.app.emit("ext-info", info);
                }
                let s = c.settings.get();
                send(json!({ "type": "pong", "requestId": request_id, "app": "Spool", "version": env!("CARGO_PKG_VERSION") }));
                send(json!({ "type": "settings", "catchDownloads": s.catch_downloads, "skipSites": s.skip_sites }));
                send(json!({ "type": "jobs", "jobs": c.jobs.snapshot() }));
                send(json!({ "type": "want_tabs" }));
            }
            "download" => {
                let req: StartRequest = serde_json::from_value(msg.get("request").cloned().unwrap_or_default()).unwrap_or_default();
                let reply = match core::request(req) {
                    Ok(id) => {
                        let pending = c.jobs.get(&id).map(|j| j.status == Status::Pending).unwrap_or(false);
                        json!({ "type": "started", "requestId": request_id, "ok": true, "jobId": id, "pending": pending })
                    }
                    Err(e) => json!({ "type": "started", "requestId": request_id, "ok": false, "error": e }),
                };
                send(reply);
            }
            "grab" => {
                let req: crate::grab::GrabRequest = serde_json::from_value(msg.get("request").cloned().unwrap_or_default()).unwrap_or_default();
                let reply = match crate::grab::open(req) {
                    Ok(id) => json!({ "type": "grabbed", "requestId": request_id, "ok": true, "grabId": id }),
                    Err(e) => json!({ "type": "grabbed", "requestId": request_id, "ok": false, "error": e }),
                };
                send(reply);
            }
            "grab_failed" => {
                let tab_id = msg.get("tabId").cloned().unwrap_or(Value::Null);
                let error = msg.get("error").and_then(Value::as_str).unwrap_or("Spool could not read this page.").to_string();
                let _ = c.app.emit("grab-failed", json!({ "tabId": tab_id, "error": error }));
            }
            "pause" => core::pause(&job_id),
            "resume" => core::resume(&job_id),
            "cancel" => core::cancel(&job_id),
            "remove" => {
                let ids: Vec<String> = serde_json::from_value(msg.get("jobIds").cloned().unwrap_or_default()).unwrap_or_default();
                core::remove(&ids);
            }
            "show" => {
                if let Some(job) = c.jobs.get(&job_id) {
                    match job.paths.first() {
                        Some(p) => crate::util::reveal(std::path::Path::new(p)),
                        None => crate::open_download_window(&c.app, &job_id),
                    }
                }
            }
            "open_job" => crate::open_download_window(&c.app, &job_id),
            "open_app" => crate::show_main_window(&c.app),
            "skip_site" => {
                let host = msg.get("host").and_then(Value::as_str).unwrap_or("").trim().trim_start_matches("www.").to_lowercase();
                let skip = msg.get("skip").and_then(Value::as_bool).unwrap_or(true);
                if !host.is_empty() {
                    c.settings.update(|s| {
                        s.skip_sites.retain(|h| h != &host);
                        if skip {
                            s.skip_sites.push(host.clone());
                        }
                    });
                    core::broadcast_settings(&c);
                }
            }
            "set_catch" => {
                let on = msg.get("on").and_then(Value::as_bool).unwrap_or(true);
                c.settings.update(|s| s.catch_downloads = on);
                core::broadcast_settings(&c);
            }
            "tabs" => {
                let tabs = msg.get("tabs").cloned().unwrap_or(Value::Array(vec![]));
                *c.hub.tabs.lock().unwrap() = Some(tabs.clone());
                let _ = c.app.emit("tabs", tabs);
            }
            _ => {}
        }
    }
    writer_task.abort();
    let still = c.hub.connected();
    let _ = c.app.emit("ext", json!({ "connected": still }));
}
