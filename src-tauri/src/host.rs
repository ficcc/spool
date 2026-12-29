//! Native-messaging host mode. Chrome/Edge run `Spool chrome-extension://<id>/`
//! with stdin/stdout connected to the extension (4-byte length + JSON). This small process
//! relays messages between the extension and the running app's named pipe (Windows) or
//! Unix domain socket (macOS, Linux).
//!
//! It does not start the app just because the browser opened or a site started a download: the
//! app is started (in the background) only when the person asks for it, by choosing Spool for a
//! download or opening it from the extension.
//! If the app is quit, the relay waits and reconnects when it runs again.

use crate::ext::pipe_name;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, WriteHalf};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};

#[cfg(windows)]
type Conn = tokio::net::windows::named_pipe::NamedPipeClient;
#[cfg(unix)]
type Conn = tokio::net::UnixStream;

#[cfg(windows)]
async fn connect(name: &str) -> Option<Conn> {
    tokio::net::windows::named_pipe::ClientOptions::new().open(name).ok()
}

#[cfg(unix)]
async fn connect(name: &str) -> Option<Conn> {
    tokio::net::UnixStream::connect(name).await.ok()
}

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
    let (inbox_tx, inbox) = unbounded_channel::<String>();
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

    relay_between(pipe_name(), inbox, to_browser, launch_app).await;
}

/// Passes messages between the browser and the app listening on `name`, until the browser
/// closes the connection.
async fn relay_between(
    name: String,
    mut inbox: UnboundedReceiver<String>,
    to_browser: UnboundedSender<String>,
    launch: impl Fn(),
) {
    let mut pipe: Option<WriteHalf<Conn>> = None;
    let mut queue: Vec<String> = Vec::new();
    // The extension says hello (its version, how it was added) once, often before the app runs.
    // It is kept, and passed on each time the app starts.
    let mut hello = json!({ "type": "hello" }).to_string();
    let mut launched: Option<Instant> = None;
    let (gone_tx, mut gone) = unbounded_channel::<()>();
    let mut tick = tokio::time::interval(Duration::from_millis(700));

    loop {
        tokio::select! {
            msg = inbox.recv() => {
                let Some(text) = msg else { break }; // the browser closed the connection
                let v: Value = serde_json::from_str(&text).unwrap_or_default();
                let kind = v.get("type").and_then(Value::as_str).unwrap_or("");
                if kind == "hello" {
                    hello = text.clone();
                }
                if pipe.is_none() {
                    pipe = join(&name, &hello, &mut queue, &to_browser, &gone_tx).await;
                    if pipe.is_some() && kind == "hello" {
                        continue; // joining has just said it
                    }
                }
                if let Some(w) = pipe.as_mut() {
                    if w.write_all(format!("{text}\n").as_bytes()).await.is_ok() {
                        continue;
                    }
                    pipe = None;
                }
                match kind {
                    "hello" | "ping" => {
                        let _ = to_browser.send(json!({ "type": "offline", "requestId": v.get("requestId") }).to_string());
                    }
                    // A download the browser started by itself never starts Spool: the browser keeps it.
                    "download" if v["request"]["handover"] == true => {
                        let _ = to_browser.send(json!({ "type": "started", "requestId": v.get("requestId"), "ok": false, "error": "Spool is not running" }).to_string());
                    }
                    "download" | "open_app" | "grab" => {
                        queue.push(text);
                        if launched.map_or(true, |t| t.elapsed() > Duration::from_secs(20)) {
                            launched = Some(Instant::now());
                            launch();
                        }
                    }
                    "cancel" | "remove" | "show" => queue.push(text),
                    _ => {}
                }
            }
            _ = tick.tick(), if pipe.is_none() => {
                pipe = join(&name, &hello, &mut queue, &to_browser, &gone_tx).await;
            }
            _ = gone.recv() => {
                // The app quit: tell the extension, and wait for it to come back.
                pipe = None;
                let _ = to_browser.send(json!({ "type": "offline" }).to_string());
            }
        }
    }
}

/// Connects to the app if it is running, and passes on the hello and whatever was waiting for it.
async fn join(
    name: &str,
    hello: &str,
    queue: &mut Vec<String>,
    to_browser: &UnboundedSender<String>,
    gone: &UnboundedSender<()>,
) -> Option<WriteHalf<Conn>> {
    let (reader, mut writer) = tokio::io::split(connect(name).await?);
    let mut first = vec![hello.to_string()];
    first.append(queue);
    for m in first {
        writer.write_all(format!("{m}\n").as_bytes()).await.ok()?;
    }
    spawn_reader(reader, to_browser.clone(), gone.clone());
    Some(writer)
}

fn spawn_reader(
    reader: tokio::io::ReadHalf<Conn>,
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

#[cfg(windows)]
fn launch_app() {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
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

#[cfg(unix)]
fn launch_app() {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    let Ok(exe) = crate::util::self_exe() else { return };
    // In its own session, so the browser ending this relay never ends the app, and without the
    // browser's message pipes (those belong to this relay only).
    let mut cmd = Command::new(&exe);
    cmd.arg("--background").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let _ = cmd.spawn();
}

#[cfg(test)]
mod tests {
    use super::*;

    const HELLO: &str = r#"{"type":"hello","version":"9.8.7","installType":"development"}"#;

    fn test_channel(test: &str) -> String {
        let id = format!("spool-relay-{test}-{}", std::process::id());
        #[cfg(windows)]
        return format!(r"\\.\pipe\{id}");
        #[cfg(unix)]
        return std::env::temp_dir().join(id).display().to_string();
    }

    /// Stands in for the app: listens on the channel and returns the relay's connection.
    #[cfg(windows)]
    async fn app_starts(name: &str) -> tokio::net::windows::named_pipe::NamedPipeServer {
        let server = tokio::net::windows::named_pipe::ServerOptions::new().create(name).unwrap();
        server.connect().await.unwrap();
        server
    }

    #[cfg(unix)]
    async fn app_starts(name: &str) -> tokio::net::UnixStream {
        let _ = std::fs::remove_file(name);
        let listener = tokio::net::UnixListener::bind(name).unwrap();
        let (stream, _) = listener.accept().await.unwrap();
        let _ = std::fs::remove_file(name);
        stream
    }

    async fn soon<T>(what: impl std::future::Future<Output = T>) -> T {
        tokio::time::timeout(Duration::from_secs(10), what).await.expect("nothing arrived within 10 seconds")
    }

    fn version(line: &str) -> String {
        let v: Value = serde_json::from_str(line).unwrap();
        v["version"].as_str().unwrap_or("").to_string()
    }

    #[tokio::test]
    async fn app_started_after_the_browser_learns_the_extension_version() {
        let name = test_channel("late");
        let (browser, inbox) = unbounded_channel();
        let (to_browser, mut replies) = unbounded_channel();
        tokio::spawn(relay_between(name.clone(), inbox, to_browser, || ()));

        browser.send(HELLO.to_string()).unwrap();
        assert!(soon(replies.recv()).await.unwrap().contains("offline"));

        let mut lines = BufReader::new(soon(app_starts(&name)).await).lines();
        let first = soon(lines.next_line()).await.unwrap().unwrap();
        assert_eq!(version(&first), "9.8.7", "the app was sent {first}");
    }

    #[tokio::test]
    async fn restarted_app_learns_the_extension_version_again() {
        let name = test_channel("restart");
        let (browser, inbox) = unbounded_channel();
        let (to_browser, mut replies) = unbounded_channel();
        tokio::spawn(relay_between(name.clone(), inbox, to_browser, || ()));

        let mut lines = BufReader::new(soon(app_starts(&name)).await).lines();
        browser.send(HELLO.to_string()).unwrap();
        while version(&soon(lines.next_line()).await.unwrap().unwrap()) != "9.8.7" {}
        drop(lines); // the app quits
        assert!(soon(replies.recv()).await.unwrap().contains("offline"));

        let mut lines = BufReader::new(soon(app_starts(&name)).await).lines();
        let first = soon(lines.next_line()).await.unwrap().unwrap();
        assert_eq!(version(&first), "9.8.7", "the app was sent {first}");
    }

    fn download(handover: bool) -> String {
        json!({ "type": "download", "requestId": "r1", "request": { "url": "http://x/f.bin", "handover": handover } }).to_string()
    }

    #[tokio::test]
    async fn caught_download_is_refused_and_does_not_start_a_closed_app() {
        let name = test_channel("caught");
        let (browser, inbox) = unbounded_channel();
        let (to_browser, mut replies) = unbounded_channel();
        let (launch, mut launched) = unbounded_channel();
        tokio::spawn(relay_between(name.clone(), inbox, to_browser, move || launch.send(()).unwrap()));

        browser.send(download(true)).unwrap();
        let reply = tokio::time::timeout(Duration::from_secs(2), replies.recv()).await.expect("the download was not refused").unwrap();
        let reply: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!((&reply["type"], &reply["requestId"], &reply["ok"]), (&json!("started"), &json!("r1"), &json!(false)));
        assert!(launched.try_recv().is_err(), "the app was started");

        // nor is it kept for later: the browser has the file by then
        let mut lines = BufReader::new(soon(app_starts(&name)).await).lines();
        soon(lines.next_line()).await.unwrap().unwrap(); // hello
        assert!(tokio::time::timeout(Duration::from_millis(500), lines.next_line()).await.is_err(), "it was sent later");
    }

    #[tokio::test]
    async fn download_the_person_asked_for_starts_a_closed_app() {
        let name = test_channel("asked");
        let (browser, inbox) = unbounded_channel();
        let (to_browser, _replies) = unbounded_channel();
        let (launch, mut launched) = unbounded_channel();
        tokio::spawn(relay_between(name.clone(), inbox, to_browser, move || launch.send(()).unwrap()));

        browser.send(download(false)).unwrap();
        soon(launched.recv()).await.unwrap();
        let mut lines = BufReader::new(soon(app_starts(&name)).await).lines();
        soon(lines.next_line()).await.unwrap().unwrap(); // hello
        assert!(soon(lines.next_line()).await.unwrap().unwrap().contains("f.bin"));
    }

    #[cfg(windows)] // on Windows the listener can exist before anyone connects to it
    #[tokio::test]
    async fn running_app_is_never_reported_as_offline() {
        let name = test_channel("running");
        let server = tokio::net::windows::named_pipe::ServerOptions::new().create(&name).unwrap();
        let (browser, inbox) = unbounded_channel();
        let (to_browser, mut replies) = unbounded_channel();
        for _ in 0..20 {
            browser.send(HELLO.to_string()).unwrap();
        }
        tokio::spawn(relay_between(name.clone(), inbox, to_browser, || ()));
        soon(server.connect()).await.unwrap();
        let mut lines = BufReader::new(server).lines();
        assert_eq!(version(&soon(lines.next_line()).await.unwrap().unwrap()), "9.8.7");
        assert!(replies.try_recv().is_err(), "the browser was told the app is offline");
    }
}
