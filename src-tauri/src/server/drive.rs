use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use tauri::AppHandle;

use crate::remote::feed;
use crate::server::events::{self, AddonKind};
use crate::{block_log_supported, instance_by_id, instance_data_dir, is_far, load_instances, record_audit, ServerInstance};

const MARK: &str = "drive-on";
const PAPER_ADDON: u32 = 49;
const MOD_ADDON: u32 = 52;
const LOOK: Duration = Duration::from_millis(300);
const UNANSWERED: Duration = Duration::from_secs(4);

fn marker(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(instance_data_dir(app, id)?.join(MARK))
}

fn allowed(app: &AppHandle, id: &str) -> Result<(), String> {
    if !instance_by_id(app, id)?.panel_host.is_empty() {
        return Err("Player control does not work on panel servers.".into());
    }
    if marker(app, id)?.exists() {
        Ok(())
    } else {
        Err("Player control is off for this server.".into())
    }
}

#[derive(Clone, Debug, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DriveServer {
    pub id: String,
    pub on: bool,
    pub needs: String,
}

fn needs(instance: &ServerInstance, kind: AddonKind) -> &'static str {
    let least = if kind == AddonKind::Paper { PAPER_ADDON } else { MOD_ADDON };
    match events::installed_addon(Path::new(&instance.path), kind) {
        _ if is_far(instance) => "",
        None => "addon",
        Some((_, version)) if version < least => "update",
        Some(_) => "",
    }
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn drive_servers(app: AppHandle) -> Result<Vec<DriveServer>, String> {
    Ok(load_instances(&app)?
        .into_iter()
        .filter(|one| one.panel_host.is_empty() && block_log_supported(one))
        .filter_map(|one| {
            let kind = events::addon_kind(&one.core)?;
            Some(DriveServer { on: allowed(&app, &one.id).is_ok(), needs: needs(&one, kind).to_string(), id: one.id })
        })
        .collect())
}

#[tauri::command(async)]
#[specta::specta]
pub(crate) fn set_drive_allowed(app: AppHandle, id: String, on: bool) -> Result<(), String> {
    let instance = instance_by_id(&app, &id)?;
    if !instance.panel_host.is_empty() {
        return Err("Player control does not work on panel servers.".into());
    }
    if on && !block_log_supported(&instance) {
        return Err("Player control needs a server that runs the Monolab add-on.".into());
    }
    let marker = marker(&app, &id)?;
    if on == marker.exists() {
        return Ok(());
    }
    if on {
        fs::write(&marker, b"").map_err(|error| error.to_string())?;
    } else {
        fs::remove_file(&marker).map_err(|error| error.to_string())?;
        feed::drive_stop(&id);
    }
    record_audit(&app, &id, "Players", "Control", if on { "Turned on player control." } else { "Turned off player control." });
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn drive_start(app: AppHandle, id: String, uuid: String) -> Result<(), String> {
    allowed(&app, &id)?;
    let (name, turn) = feed::drive_start(&id, &uuid)?;
    record_audit(&app, &id, "Players", "Control", &format!("Started controlling {name}."));
    tauri::async_runtime::spawn(async move {
        let started = Instant::now();
        let why = loop {
            tokio::time::sleep(LOOK).await;
            match feed::drive_end(&id, &uuid, turn) {
                Some(why) => break why,
                None if started.elapsed() > UNANSWERED && !feed::drive_held(&id) => break "unanswered".to_string(),
                None => {}
            }
        };
        feed::drive_forget(&id, &uuid, turn);
        let spent = started.elapsed().as_secs();
        let detail = if why == "escaped" {
            format!("Stopped controlling {name} after {spent} s: the player broke free.")
        } else {
            format!("Stopped controlling {name} after {spent} s.")
        };
        record_audit(&app, &id, "Players", "Control", &detail);
    });
    Ok(())
}

#[derive(Clone, Debug, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DriveInput {
    pub forward: f64,
    pub left: f64,
    pub jump: bool,
    pub yaw: f64,
    pub pitch: f64,
    pub hit: bool,
    pub use_block: bool,
    #[serde(default)]
    pub close: bool,
}

impl DriveInput {
    pub fn lines(&self, uuid: &str) -> Result<Vec<String>, String> {
        if [self.forward, self.left, self.yaw, self.pitch].iter().any(|one| !one.is_finite()) {
            return Err("That input can't be read.".into());
        }
        let jump = u8::from(self.jump);
        let (forward, left) = (self.forward.clamp(-1.0, 1.0), self.left.clamp(-1.0, 1.0));
        let mut out =
            vec![format!("drive go {uuid} {forward:.2} {left:.2} {jump} {:.2} {:.2}", self.yaw % 360.0, self.pitch.clamp(-90.0, 90.0))];
        if self.hit {
            out.push(format!("drive hit {uuid}"));
        }
        if self.use_block {
            out.push(format!("drive use {uuid}"));
        }
        if self.close {
            out.push(format!("drive close {uuid}"));
        }
        Ok(out)
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn drive_send(id: String, uuid: String, input: DriveInput) -> Result<bool, String> {
    Ok(feed::drive_send(&id, &uuid, input.lines(&uuid)?))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn drive_stop(id: String) -> Result<(), String> {
    feed::drive_stop(&id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn input_becomes_plain_lines() {
        let mut input =
            DriveInput { forward: 4.0, left: -1.0, jump: true, yaw: 725.0, pitch: -120.0, hit: false, use_block: true, close: false };
        assert_eq!(input.lines("u").unwrap(), ["drive go u 1.00 -1.00 1 5.00 -90.00", "drive use u"]);
        input.close = true;
        assert_eq!(input.lines("u").unwrap()[2], "drive close u");
        input.yaw = f64::NAN;
        assert!(input.lines("u").is_err());
    }
}
