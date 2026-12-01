//! Native-messaging host mode. Chrome/Edge run `Spool.exe chrome-extension://<id>/`
//! with stdin/stdout connected to the extension (4-byte length + JSON). This small process
//! relays messages between the extension and the running app's named pipe.
//!
//! It does not start the app just because the browser opened: the app is started (in the
//! background) only when the extension actually hands over a download or asks to open it.
//! If the app is quit, the relay waits and reconnects when it runs again.

use crate::ext::pipe_name;
use serde_json::{json, Value};
use std::os::windows::process::CommandExt;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, WriteHalf};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

const DETACHED_PROCESS: u32 = 0x0000_0008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

pub fn run() {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("runtime");
    rt.block_on(relay());
}

async fn relay() {
    // Everything written to the browser goes through one task, one framed message at a time.
    let (to_browser, mut outbox) = unbounded_channel::<String>();
    tokio::spawn(async move {
        let mut out = tokio::io::stdout();
        while let Some(json) = outbox.recv().await {
            let body = json.as_bytes();
            if out.write_all(&(body.len() as u32).to_le_bytes()).await.is_err() || out.write_all(body).await.is_err() {
                break;
            }
            let _ = out.flush().await;
        }
    });

    // Messages from the browser.
    let (inbox_tx, mut inbox) = unbounded_channel::<String>();
    tokio::spawn(async move {
        let mut stdin = tokio::io::stdin();
        loop {
            let mut len = [0u8; 4];
            if stdin.read_exact(&mut len).await.is_err() {
                break;
            }
            let mut body = vec![0u8; u32::from_le_bytes(len) as usize];
            if stdin.read_exact(&mut body).await.is_err() {
                break;
            }
            if inbox_tx.send(String::from_utf8_lossy(&body).into_owned()).is_err() {
                break;
            }
        }
    });

    let name = pipe_name();
    let mut pipe: Option<WriteHalf<NamedPipeClient>> = None;
    let mut queue: Vec<String> = Vec::new();
    let mut launched: Option<Instant> = None;
    let (gone_tx, mut gone) = unbounded_channel::<()>();
    let mut tick = tokio::time::interval(Duration::from_millis(700));

    loop {
        tokio::select! {
            msg = inbox.recv() => {
                let Some(text) = msg else { break }; // the browser closed the connection
                if let Some(w) = pipe.as_mut() {
                    if w.write_all(format!("{text}\n").as_bytes()).await.is_ok() {
                        continue;
                    }
                    pipe = None;
                }
                let v: Value = serde_json::from_str(&text).unwrap_or_default();
                match v.get("type").and_then(Value::as_str).unwrap_or("") {
                    "hello" | "ping" => {
                        let _ = to_browser.send(json!({ "type": "offline", "requestId": v.get("requestId") }).to_string());
                    }
                    "download" | "open_app" => {
                        queue.push(text);
                        if launched.map_or(true, |t| t.elapsed() > Duration::from_secs(20)) {
                            launched = Some(Instant::now());
                            launch_app();
                        }
                    }
                    "cancel" | "remove" | "show" => queue.push(text),
                    _ => {}
                }
            }
            _ = tick.tick(), if pipe.is_none() => {
                if let Ok(client) = ClientOptions::new().open(&name) {
                    let (reader, mut writer) = tokio::io::split(client);
                    let mut first = vec![json!({ "type": "hello" }).to_string()];
                    first.append(&mut queue);
                    let mut ok = true;
                    for m in first {
                        if writer.write_all(format!("{m}\n").as_bytes()).await.is_err() {
                            ok = false;
                            break;
                        }
                    }
                    if ok {
                        pipe = Some(writer);
                        spawn_reader(reader, to_browser.clone(), gone_tx.clone());
                    }
                }
            }
            _ = gone.recv() => {
                // The app quit: tell the extension, and wait for it to come back.
                pipe = None;
                let _ = to_browser.send(json!({ "type": "offline" }).to_string());
            }
        }
    }
}

fn spawn_reader(
    reader: tokio::io::ReadHalf<NamedPipeClient>,
    to_browser: UnboundedSender<String>,
    gone: UnboundedSender<()>,
) {
    tokio::spawn(async move {
        let mut lines = BufReader::new(reader).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if to_browser.send(line).is_err() {
                return;
            }
        }
        let _ = gone.send(());
    });
}

fn launch_app() {
    use std::process::{Command, Stdio};
    let Ok(exe) = std::env::current_exe() else { return };
    // Start the app outside the browser's process group so it keeps running on its own, and
    // without the browser's message pipes (those belong to this relay only).
    let base = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
    let spawn = |flags: u32| {
        Command::new(&exe)
            .arg("--background")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(flags)
            .spawn()
            .is_ok()
    };
    if !spawn(base | CREATE_BREAKAWAY_FROM_JOB) {
        spawn(base);
    }
}
