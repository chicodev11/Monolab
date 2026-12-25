use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::server::block_log::{full_block, BlockEdit, BlockEditAsk, RollbackResult};

const KEEP: usize = 20;
const WAIT: Duration = Duration::from_secs(45);

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BlockProposal {
    pub id: String,
    pub server: String,
    pub server_name: String,
    pub world: String,
    pub note: String,
    pub step: String,
    pub edits: Vec<BlockEdit>,
    pub blocks: u32,
    pub unloaded: u32,
}

#[derive(Clone, Debug)]
enum State {
    Waiting,
    Placing,
    Placed(RollbackResult),
    Denied(String),
    Failed(String),
}

struct Held {
    next: u64,
    all: Vec<(BlockProposal, State)>,
}

fn held() -> &'static (Mutex<Held>, Condvar) {
    static HELD: OnceLock<(Mutex<Held>, Condvar)> = OnceLock::new();
    HELD.get_or_init(|| (Mutex::new(Held { next: 0, all: Vec::new() }), Condvar::new()))
}

fn lock() -> std::sync::MutexGuard<'static, Held> {
    held().0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn waiting() -> Vec<BlockProposal> {
    lock().all.iter().filter(|(_, state)| matches!(state, State::Waiting | State::Placing)).map(|(one, _)| one.clone()).collect()
}

fn tell(app: &AppHandle) {
    let _ = app.emit_to("main", "block-proposals", waiting());
}

fn set(id: &str, next: State) {
    if let Some(one) = lock().all.iter_mut().find(|(one, _)| one.id == id) {
        one.1 = next;
    }
    held().1.notify_all();
}

pub fn parse(text: &str) -> Result<Vec<BlockEdit>, String> {
    let mut out = Vec::new();
    for (at, line) in text.lines().map(str::trim).enumerate().filter(|(_, line)| !line.is_empty()) {
        let wrong = || format!("Line {} is not `x y z block` or `x1 y1 z1 x2 y2 z2 block [only block]`: {line}", at + 1);
        let words: Vec<&str> = line.split_whitespace().collect();
        let numbers: Vec<i32> = words.iter().map_while(|one| one.parse().ok()).collect();
        let area = match numbers[..] {
            [x, y, z] => [x, y, z, x, y, z],
            [ax, ay, az, bx, by, bz] => [ax.min(bx), ay.min(by), az.min(bz), ax.max(bx), ay.max(by), az.max(bz)],
            _ => return Err(wrong()),
        };
        let (block, only) = match words[numbers.len()..] {
            [block] => (block, ""),
            [block, "only", only] => (block, only),
            _ => return Err(wrong()),
        };
        out.push(BlockEdit { area, block: full_block(&block.to_ascii_lowercase()), only: full_block(&only.to_ascii_lowercase()) });
    }
    if out.is_empty() {
        return Err("`changes` is empty.".into());
    }
    Ok(out)
}

pub fn propose(app: &AppHandle, server: &str, world: &str, changes: &str, note: &str, step: &str) -> Result<String, String> {
    let ask = BlockEditAsk { world: world.to_string(), edits: parse(changes)? };
    let found = tauri::async_runtime::block_on(crate::server::commands::run_block_edit(app, server, &ask, true))?;
    if found.ready == 0 {
        return Ok(if found.missing > 0 {
            "Nothing was proposed: that place was never generated or is outside the world's height.".into()
        } else {
            "Nothing was proposed: every block there is already like that.".into()
        });
    }
    let server_name = crate::instance_by_id(app, server)?.name;
    let id = {
        let mut held = lock();
        held.next += 1;
        let id = format!("p{}", held.next);
        let one = BlockProposal {
            id: id.clone(),
            server: server.to_string(),
            server_name,
            world: ask.world,
            note: note.trim().chars().take(600).collect(),
            step: step.trim().chars().take(80).collect(),
            edits: ask.edits,
            blocks: found.ready,
            unloaded: found.missing,
        };
        held.all.push((one, State::Waiting));
        while held.all.len() > KEEP {
            let Some(old) = held.all.iter().position(|(_, state)| !matches!(state, State::Waiting | State::Placing)) else { break };
            held.all.remove(old);
        }
        id
    };
    tell(app);
    crate::agent::team_agent::call_attention(app);
    outcome(server, &id)
}

pub fn outcome(server: &str, id: &str) -> Result<String, String> {
    let until = Instant::now() + WAIT;
    let mut all = lock();
    loop {
        let (one, state) = all
            .all
            .iter()
            .rev()
            .find(|(one, _)| one.server == server && (id.is_empty() || one.id == id))
            .ok_or("There is no such proposal for this server.")?;
        match state {
            State::Placed(done) => {
                return Ok(format!(
                    "The user allowed proposal {}: {} blocks changed, {} were already right, {} could not be placed. The user can undo it in the app.",
                    one.id, done.ready, done.already, done.missing
                ))
            }
            State::Denied(reply) if !reply.is_empty() => {
                return Ok(format!(
                    "The user wants proposal {} changed before it is built. Nothing was placed. They wrote: {reply}\nPropose this part again with that change.",
                    one.id
                ))
            }
            State::Denied(_) => {
                return Ok(format!("The user said no to proposal {}. Nothing was placed. Ask what they would like instead.", one.id))
            }
            State::Failed(why) => return Err(format!("The user allowed proposal {}, but placing failed: {why}", one.id)),
            State::Waiting | State::Placing => {}
        }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(format!(
                "Proposal {} ({} blocks) is on the user's screen and waits for their answer. Nothing is placed yet. Don't place these blocks another way. Call block_proposal to wait for the answer, or end your turn and let the user look at it.",
                one.id, one.blocks
            ));
        }
        all = held().1.wait_timeout(all, left).unwrap_or_else(std::sync::PoisonError::into_inner).0;
    }
}

#[tauri::command]
#[specta::specta]
pub fn block_proposals() -> Vec<BlockProposal> {
    waiting()
}

#[tauri::command(async)]
#[specta::specta]
pub async fn answer_block_proposal(app: AppHandle, id: String, allow: bool, reply: String) -> Result<RollbackResult, String> {
    let one = {
        let mut held = lock();
        let found = held
            .all
            .iter_mut()
            .find(|(one, state)| one.id == id && matches!(state, State::Waiting))
            .ok_or("That request isn't waiting any more.")?;
        found.1 = if allow { State::Placing } else { State::Denied(reply.trim().chars().take(1000).collect()) };
        found.0.clone()
    };
    held().1.notify_all();
    if !allow {
        tell(&app);
        return Ok(RollbackResult::default());
    }
    let ask = BlockEditAsk { world: one.world, edits: one.edits };
    let done = crate::server::commands::run_block_edit(&app, &one.server, &ask, false).await;
    set(
        &id,
        match &done {
            Ok(result) => State::Placed(result.clone()),
            Err(why) => State::Failed(why.clone()),
        },
    );
    tell(&app);
    done
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_changes_an_agent_writes() {
        let all = parse("10 64 -5 stone\n\n20 70 9 10 64 5 create:shaft[axis=x] only Dirt\n").unwrap();
        assert_eq!(all[0], BlockEdit { area: [10, 64, -5, 10, 64, -5], block: "minecraft:stone".into(), only: String::new() });
        assert_eq!(all[1], BlockEdit { area: [10, 64, 5, 20, 70, 9], block: "create:shaft[axis=x]".into(), only: "minecraft:dirt".into() });
        assert!(parse("").is_err());
        assert!(parse("10 64 stone").is_err());
        assert!(parse("10 64 5").is_err());
        assert!(parse("1 2 3 stone 5").unwrap_err().starts_with("Line 1"));
    }

    #[test]
    fn an_unknown_proposal_is_an_error() {
        assert!(outcome("nowhere", "p0").is_err());
    }
}
