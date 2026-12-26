use crate::*;

pub(crate) fn sane_min_memory(min: u32, max: u32) -> u32 {
    if min == 0 {
        return max;
    }
    min.clamp(256, max)
}

pub(crate) fn default_memory_mib() -> u32 {
    4096
}

pub(crate) fn default_java_path() -> String {
    "java".into()
}

pub(crate) fn default_launch_mode() -> String {
    "jar".into()
}

pub(crate) fn servers_root_setting_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    Ok(data_dir.join("servers-root.txt"))
}

pub(crate) fn default_servers_root(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(appdata) = std::env::var("APPDATA") {
        let path = PathBuf::from(appdata).join("Monolab").join("servers");
        if path.is_dir() {
            return Ok(path);
        }
    }
    let fallback = app.path().monolab_data_dir().or_else(|_| app.path().document_dir()).map_err(|error| error.to_string())?;
    Ok(fallback.join("servers"))
}

pub(crate) fn managed_servers_root(app: &AppHandle) -> Result<PathBuf, String> {
    let chosen = servers_root_setting_path(app)
        .ok()
        .and_then(|path| app::store::read_text(&path).ok().flatten())
        .map(|text| PathBuf::from(text.trim()))
        .filter(|path| !path.as_os_str().is_empty() && path.is_dir());
    let root = match chosen {
        Some(path) => path,
        None => default_servers_root(app)?,
    };
    fs::create_dir_all(&root).map_err(|error| format!("Could not create the default server folder: {error}"))?;
    Ok(root)
}

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct AppSettings {
    pub(crate) auto_backup_on_save: bool,
    pub(crate) open_console_on_start: bool,
    pub(crate) default_memory_mib: u32,
    #[serde(default)]
    pub(crate) default_jvm_args: String,
    pub(crate) keep_backup_days: u32,
    #[serde(default)]
    pub(crate) keep_auto_backups: u32,
    pub(crate) console_line_limit: u32,
    #[serde(default)]
    pub(crate) backup_root: String,
    #[serde(default)]
    pub(crate) backup_worlds_only: bool,
    #[serde(default)]
    pub(crate) backup_include_git: bool,
    #[serde(default)]
    pub(crate) backup_only_changes: bool,
    #[serde(default)]
    pub(crate) web_panel: bool,
    #[serde(default = "default_web_port")]
    pub(crate) web_panel_port: u16,
    #[serde(default)]
    pub(crate) web_direct: bool,
    #[serde(default)]
    pub(crate) web_https: bool,
    #[serde(default)]
    pub(crate) web_bind: String,
    #[serde(default)]
    pub(crate) web_accounts: Vec<web::auth::Account>,
    #[serde(default)]
    pub(crate) web_invites: Vec<web::auth::Invite>,
    #[serde(default)]
    pub(crate) custom_roles: Vec<web::auth::CustomRole>,
    #[serde(default)]
    pub(crate) relay_name: String,
    #[serde(default)]
    pub(crate) monolink_teams: Vec<monolink::team::TeamLink>,
    #[serde(default = "default_true")]
    pub(crate) close_to_tray: bool,
    #[serde(default)]
    pub(crate) tray_hint_shown: bool,
    #[serde(default)]
    pub(crate) discord_presence: bool,
    #[serde(default = "default_update_channel")]
    pub(crate) update_channel: String,
    #[serde(default = "default_true")]
    pub(crate) anonymous_stats: bool,
    #[serde(default)]
    pub(crate) stats_notice_seen: bool,
    #[serde(default = "default_keep_awake")]
    pub(crate) keep_awake: String,
    #[serde(default)]
    pub(crate) agent_crash: bool,
    #[serde(default)]
    pub(crate) agent_morning: String,
    #[serde(default = "default_lag_tps")]
    pub(crate) lag_tps: u32,
    #[serde(default = "default_lag_minutes")]
    pub(crate) lag_minutes: u32,
    #[serde(default)]
    pub(crate) lag_quiet: Vec<String>,
    #[serde(default)]
    pub(crate) trash_days: u32,
    #[serde(default = "default_map_store_mib")]
    pub(crate) map_store_mib: u32,
}

pub(crate) fn default_lag_tps() -> u32 {
    15
}

pub(crate) fn default_lag_minutes() -> u32 {
    1
}

pub(crate) fn default_map_store_mib() -> u32 {
    512
}

pub(crate) fn default_keep_awake() -> String {
    "off".into()
}

pub(crate) fn default_update_channel() -> String {
    "stable".into()
}

pub(crate) fn default_true() -> bool {
    true
}

pub(crate) fn default_web_port() -> u16 {
    25566
}

pub(crate) const OLD_WEB_PORT: u16 = 25580;

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            auto_backup_on_save: false,
            open_console_on_start: true,
            default_memory_mib: 4096,
            default_jvm_args: String::new(),
            keep_backup_days: 30,
            keep_auto_backups: 0,
            console_line_limit: 2000,
            backup_root: String::new(),
            backup_worlds_only: false,
            backup_include_git: false,
            backup_only_changes: false,
            web_panel: false,
            web_panel_port: default_web_port(),
            web_direct: false,
            web_https: false,
            web_bind: String::new(),
            web_accounts: Vec::new(),
            web_invites: Vec::new(),
            custom_roles: Vec::new(),
            relay_name: String::new(),
            monolink_teams: Vec::new(),
            close_to_tray: true,
            tray_hint_shown: false,
            discord_presence: false,
            update_channel: default_update_channel(),
            anonymous_stats: true,
            stats_notice_seen: false,
            keep_awake: default_keep_awake(),
            agent_crash: false,
            agent_morning: String::new(),
            lag_tps: default_lag_tps(),
            lag_minutes: default_lag_minutes(),
            lag_quiet: Vec::new(),
            trash_days: 0,
            map_store_mib: default_map_store_mib(),
        }
    }
}

pub(crate) fn app_settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().monolab_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| format!("Could not create the app data folder: {error}"))?;
    Ok(data_dir.join("settings.json"))
}

pub(crate) fn read_app_settings(app: &AppHandle) -> AppSettings {
    let mut settings: AppSettings = match app_settings_path(app) {
        Ok(path) => match app::store::read(&path) {
            Ok(found) => found.unwrap_or_default(),
            Err(_) => {
                app::store::set_aside(&path);
                AppSettings::default()
            }
        },
        Err(_) => AppSettings::default(),
    };
    if settings.web_panel_port == OLD_WEB_PORT {
        settings.web_panel_port = default_web_port();
    }
    backups::ONLY_CHANGES.store(settings.backup_only_changes, std::sync::atomic::Ordering::Relaxed);
    backups::INCLUDE_GIT.store(settings.backup_include_git, std::sync::atomic::Ordering::Relaxed);
    settings
}

impl AppSettings {
    pub(crate) fn without_secrets(mut self) -> Self {
        for account in &mut self.web_accounts {
            account.hash.clear();
        }
        for invite in &mut self.web_invites {
            invite.digest.clear();
        }
        self
    }
}

pub(crate) fn relay_name_or_default(name: &str) -> String {
    let name = relay_proto::clean_name(name);
    if name != "Monolab" || std::env::var("COMPUTERNAME").is_err() {
        return name;
    }
    let computer = std::env::var("COMPUTERNAME").unwrap_or_default();
    match dev_profile() {
        Some(profile) => relay_proto::clean_name(&format!("{computer} ({profile})")),
        None => relay_proto::clean_name(&computer),
    }
}

pub(crate) fn role_name(role: &str, custom: &[web::auth::CustomRole]) -> String {
    custom.iter().find(|one| one.id == role).map(|one| one.name.clone()).unwrap_or_else(|| role.to_string())
}

pub(crate) fn custom_roles(app: &AppHandle) -> Vec<web::auth::CustomRole> {
    read_app_settings(app).custom_roles
}

#[cfg(test)]
mod portable_settings_tests {
    #[test]
    fn secrets_and_web_switches_stay_home() {
        let settings = super::AppSettings { web_panel: true, relay_name: "pc".into(), default_memory_mib: 8192, ..Default::default() };
        let portable = super::portable_settings(&settings);
        assert_eq!(portable.get("defaultMemoryMib"), Some(&serde_json::json!(8192)));
        for key in ["webPanel", "webAccounts", "webInvites", "webDirect", "customRoles", "monolinkTeams", "relayName"] {
            assert!(!portable.contains_key(key), "{key} must not travel");
        }
    }

    #[test]
    fn import_takes_only_portable_keys_and_lists_changes() {
        let current = super::AppSettings::default();
        let incoming = serde_json::json!({ "defaultMemoryMib": 2048, "webPanel": true, "webDirect": true, "closeToTray": true });
        let merged = super::merged_settings(&current, &incoming).unwrap();
        assert_eq!(merged.default_memory_mib, 2048);
        assert!(!merged.web_panel && !merged.web_direct);
        let changes = super::setting_changes(&current, &incoming).unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].key, "defaultMemoryMib");
        assert_eq!((changes[0].from.as_str(), changes[0].to.as_str()), ("4096", "2048"));
    }
}

pub(crate) const PORTABLE_SETTINGS: &[&str] = &[
    "autoBackupOnSave",
    "openConsoleOnStart",
    "defaultMemoryMib",
    "defaultJvmArgs",
    "keepBackupDays",
    "keepAutoBackups",
    "consoleLineLimit",
    "backupRoot",
    "backupWorldsOnly",
    "backupIncludeGit",
    "backupOnlyChanges",
    "closeToTray",
    "keepAwake",
    "agentCrash",
    "agentMorning",
    "discordPresence",
    "updateChannel",
    "lagTps",
    "lagMinutes",
    "trashDays",
    "mapStoreMib",
];

pub(crate) fn portable_settings(settings: &AppSettings) -> serde_json::Map<String, serde_json::Value> {
    let all = serde_json::to_value(settings).unwrap_or_default();
    PORTABLE_SETTINGS.iter().filter_map(|key| all.get(*key).map(|value| (key.to_string(), value.clone()))).collect()
}

pub(crate) fn merged_settings(current: &AppSettings, incoming: &serde_json::Value) -> Result<AppSettings, String> {
    let mut all = serde_json::to_value(current).map_err(|error| error.to_string())?;
    if let (Some(target), Some(source)) = (all.as_object_mut(), incoming.as_object()) {
        for key in PORTABLE_SETTINGS {
            if let Some(value) = source.get(*key) {
                target.insert(key.to_string(), value.clone());
            }
        }
    }
    serde_json::from_value(all).map_err(|error| format!("The app settings in the file are malformed: {error}"))
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SettingChange {
    pub(crate) key: String,
    pub(crate) from: String,
    pub(crate) to: String,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SettingsImportPreview {
    pub(crate) changes: Vec<SettingChange>,
    pub(crate) new_servers: Vec<String>,
    pub(crate) skipped_servers: usize,
    pub(crate) new_bookmarks: usize,
    pub(crate) display: String,
}

pub(crate) fn setting_changes(current: &AppSettings, incoming: &serde_json::Value) -> Result<Vec<SettingChange>, String> {
    let before = portable_settings(current);
    let after = portable_settings(&merged_settings(current, incoming)?);
    Ok(PORTABLE_SETTINGS
        .iter()
        .filter_map(|key| {
            let from = before.get(*key)?;
            let to = after.get(*key)?;
            (from != to).then(|| SettingChange { key: key.to_string(), from: from.to_string(), to: to.to_string() })
        })
        .collect())
}
