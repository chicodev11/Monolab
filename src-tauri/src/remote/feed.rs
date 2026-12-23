use super::{connect, quote};
use crate::app::locks::LockExt;
use crate::server::events::{watch_parts, WatchState};
use russh::ChannelMsg;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::sync::Notify;

const UNUSED: Duration = Duration::from_secs(10);
const SILENT: Duration = Duration::from_secs(15);
const WAIT: Duration = Duration::from_millis(900);
const STALE_SECS: u64 = 10;
const LONGEST: usize = 8 * 1024 * 1024;
const AHEAD: &[u8] = b"\n\n";

const SCRIPT: &str = r#"cd @FOLDER@ 2>/dev/null || exit 3
n=0; same=0; was=
while read -r _; do
while :; do
if [ $((n % 16)) -eq 0 ] || [ $same -gt 100 ]; then touch watch.on; printf 'T%s\n' "$(date +%s)" || exit 0; fi
n=$((n + 1))
sign=$(stat -c '%i %y' watch.json 2>/dev/null || stat -f '%i %Fm' watch.json 2>/dev/null)
if [ -n "$sign" ] && [ "$sign" != "$was" ]; then was=$sign; same=0; break; fi
same=$((same + 1))
if [ $same -gt 100 ]; then sleep 1; else sleep 0.03 2>/dev/null || sleep 1; fi
done
printf D; tr -d '\n' < watch.json; echo
done"#;

#[derive(Default)]
struct Held {
    clock: u64,
    beat: Option<Instant>,
    asked: Option<Instant>,
    running: bool,
    seq: u64,
    given: u64,
    state: Option<(u64, WatchState)>,
    trouble: Option<String>,
}

#[derive(Default)]
struct Feed {
    held: Mutex<Held>,
    fresh: Notify,
}

fn feed(key: &str) -> Arc<Feed> {
    static FEEDS: OnceLock<Mutex<HashMap<String, Arc<Feed>>>> = OnceLock::new();
    FEEDS.get_or_init(Default::default).locked().entry(key.to_string()).or_default().clone()
}

impl Held {
    fn hear(&mut self, line: &str) -> bool {
        self.beat = Some(Instant::now());
        if let Some(clock) = line.strip_prefix('T') {
            self.clock = clock.trim().parse().unwrap_or(self.clock);
            return false;
        }
        let Some(text) = line.strip_prefix('D') else { return false };
        self.state = watch_parts(text);
        self.seq += 1;
        true
    }

    fn now(&self) -> Option<WatchState> {
        self.beat.filter(|at| at.elapsed() < SILENT)?;
        let (at, state) = self.state.as_ref()?;
        (self.clock.saturating_sub(*at) <= STALE_SECS).then(|| state.clone())
    }

    fn wanted(&self) -> bool {
        self.asked.is_some_and(|at| at.elapsed() < UNUSED)
    }
}

pub fn command(folder: &str, data: &str) -> String {
    let at = quote(&format!("{}/{data}", folder.trim_end_matches('/')));
    format!("sh -c {}", quote(&SCRIPT.replace("@FOLDER@", &at)))
}

pub async fn watch(app: &AppHandle, host_id: &str, id: &str, folder: &str, data: &str) -> Result<Option<WatchState>, String> {
    let feed = feed(id);
    let news = feed.fresh.notified();
    tokio::pin!(news);
    news.as_mut().enable();
    let (start, waiting) = {
        let mut held = feed.held.locked();
        held.asked = Some(Instant::now());
        let start = !held.running;
        if start {
            held.running = true;
            held.trouble = None;
        }
        (start, held.seq == held.given)
    };
    if start {
        let (app, host, line, feed) = (app.clone(), host_id.to_string(), command(folder, data), feed.clone());
        tauri::async_runtime::spawn(async move {
            let end = listen(&app, &host, &line, &feed).await;
            let mut held = feed.held.locked();
            held.running = false;
            held.trouble = end.err();
            drop(held);
            feed.fresh.notify_waiters();
        });
    }
    if waiting {
        let _ = tokio::time::timeout(WAIT, news).await;
    }
    let mut held = feed.held.locked();
    held.given = held.seq;
    if let Some(trouble) = held.trouble.take() {
        return Err(trouble);
    }
    Ok(held.now())
}

async fn listen(app: &AppHandle, host_id: &str, line: &str, feed: &Feed) -> Result<(), String> {
    let conn = connect(app, host_id).await?;
    let mut channel = conn.handle.channel_open_session().await.map_err(|error| format!("Could not open an SSH channel: {error}"))?;
    channel.exec(true, line).await.map_err(|error| format!("Could not send the command: {error}"))?;
    channel.data(AHEAD).await.map_err(|error| format!("Could not send the command: {error}"))?;
    let mut rest: Vec<u8> = Vec::new();
    let mut heard = Instant::now();
    while feed.held.locked().wanted() && heard.elapsed() < SILENT {
        let message = match tokio::time::timeout(Duration::from_secs(1), channel.wait()).await {
            Ok(Some(message)) => message,
            Ok(None) => break,
            Err(_) => continue,
        };
        let ChannelMsg::Data { data } = message else { continue };
        heard = Instant::now();
        let seen = rest.len();
        rest.extend_from_slice(&data);
        if rest.len() > LONGEST {
            break;
        }
        let Some(last) = rest[seen..].iter().rposition(|byte| *byte == b'\n').map(|at| seen + at) else { continue };
        let whole: Vec<u8> = rest.drain(..=last).collect();
        let mut got = 0;
        for line in String::from_utf8_lossy(&whole).lines() {
            got += usize::from(feed.held.locked().hear(line));
        }
        if got > 0 {
            feed.fresh.notify_waiters();
            if channel.data(&vec![b'\n'; got][..]).await.is_err() {
                break;
            }
        }
    }
    let _ = channel.eof().await;
    let _ = channel.close().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINE: &str = r#"D{"at":1700000000500,"players":[{"n":"Alex","u":"y","w":"minecraft:overworld","x":1}],"blocks":[]}"#;

    #[test]
    fn keeps_the_newest_state_while_the_server_is_awake() {
        let mut held = Held::default();
        assert!(!held.hear("T1700000001"));
        assert!(held.now().is_none());
        assert!(held.hear(LINE));
        assert_eq!(held.now().unwrap().players[0].name, "Alex");
        assert!(!held.hear("T1700000060"));
        assert!(held.now().is_none());
        assert!(held.hear("Dbroken"));
        assert!(held.now().is_none());
    }

    #[test]
    fn quotes_the_folder() {
        let line = command("/srv/it's/", "config/monolab");
        assert!(line.starts_with("sh -c '"), "{line}");
        assert!(line.contains("watch.json"));
        assert!(!line.contains("@FOLDER@"));
    }
}
