use std::sync::Arc;

use axum::extract::{FromRequestParts, Path, Query, Request, State};
use axum::http::request::Parts;
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::Shared;
use super::http::{ApiError, Me, kick, teams_changed_for, user_json};
use super::store::{Store, User};
use super::util::{DAY, now};
use crate::proxy::Own;

pub const MESSAGE_MAX: usize = 300;
pub const NOTICE_MAX: usize = 500;
const LOG_MOST: u32 = 200;
const FOUND_MOST: u32 = 50;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Service {
    pub maintenance: bool,
    pub message: String,
    pub relay_paused: bool,
    pub min_app: String,
    pub notice: String,
}

impl Service {
    pub fn message_for_apps(&self) -> String {
        json!({
            "type": "service",
            "maintenance": self.maintenance,
            "message": self.message,
            "relay_paused": self.relay_paused,
            "min_app": self.min_app,
            "notice": self.notice,
        })
        .to_string()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    pub user: User,
    pub created_at: u64,
    pub disabled: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LogItem {
    pub at: u64,
    pub actor: String,
    pub action: String,
    pub target: String,
    pub detail: String,
}

pub fn version_parts(text: &str) -> Option<Vec<u64>> {
    let core = text.trim().trim_start_matches('v').split(['-', '+']).next()?;
    if core.is_empty() {
        return None;
    }
    core.split('.').map(|part| part.parse::<u64>().ok()).collect()
}

pub fn older_than(have: &str, least: &str) -> bool {
    let Some(least) = version_parts(least) else { return false };
    let Some(have) = version_parts(have) else { return true };
    let width = have.len().max(least.len());
    let pad = |parts: &[u64]| (0..width).map(|at| parts.get(at).copied().unwrap_or(0)).collect::<Vec<_>>();
    pad(&have) < pad(&least)
}

fn found_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Found> {
    Ok(Found {
        user: User {
            id: row.get(0)?,
            handle: row.get(1)?,
            avatar: row.get(2)?,
            handle_changed_at: row.get::<_, i64>(3)? as u64,
            number: row.get::<_, Option<i64>>(4)?.unwrap_or(0) as u64,
        },
        created_at: row.get::<_, i64>(5)? as u64,
        disabled: row.get(6)?,
    })
}

const FOUND_COLS: &str = "id, handle, avatar_url, handle_changed_at, number, created_at, disabled_at IS NOT NULL";

impl Store {
    pub(super) fn give_staff(db: &Connection) -> rusqlite::Result<()> {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS service (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS own_limits (
                user TEXT PRIMARY KEY,
                rate INTEGER,
                daily INTEGER,
                per_name INTEGER
            );
            CREATE TABLE IF NOT EXISTS staff_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                at INTEGER NOT NULL,
                actor TEXT NOT NULL,
                action TEXT NOT NULL,
                target TEXT NOT NULL,
                detail TEXT NOT NULL
            );",
        )
    }

    pub fn service(&self) -> rusqlite::Result<Service> {
        let text: Option<String> =
            self.db().query_row("SELECT value FROM service WHERE key = 'service'", [], |row| row.get(0)).optional()?;
        Ok(text.and_then(|one| serde_json::from_str(&one).ok()).unwrap_or_default())
    }

    pub fn set_service(&self, service: &Service) -> rusqlite::Result<()> {
        let text = serde_json::to_string(service).unwrap_or_else(|_| "{}".into());
        self.db()
            .execute("INSERT INTO service (key, value) VALUES ('service', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1", params![text])?;
        Ok(())
    }

    pub fn own_limits_all(&self) -> rusqlite::Result<Vec<(String, Own)>> {
        let db = self.db();
        let mut query = db.prepare("SELECT user, rate, daily, per_name FROM own_limits")?;
        let rows = query.query_map([], |row| Ok((row.get::<_, String>(0)?, own_row(row)?)))?;
        rows.collect()
    }

    pub fn own_limits(&self, user: &str) -> rusqlite::Result<Own> {
        Ok(self
            .db()
            .query_row("SELECT user, rate, daily, per_name FROM own_limits WHERE user = ?1", params![user], own_row)
            .optional()?
            .unwrap_or_default())
    }

    pub fn set_own_limits(&self, user: &str, own: Own) -> rusqlite::Result<()> {
        let db = self.db();
        if own == Own::default() {
            db.execute("DELETE FROM own_limits WHERE user = ?1", params![user])?;
        } else {
            let wide = |value: Option<u64>| value.map(|one| one.min(i64::MAX as u64) as i64);
            db.execute(
                "INSERT INTO own_limits (user, rate, daily, per_name) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(user) DO UPDATE SET rate = ?2, daily = ?3, per_name = ?4",
                params![user, wide(own.rate), wide(own.daily), wide(own.per_name)],
            )?;
        }
        Ok(())
    }

    pub fn add_staff_log(&self, item: &LogItem) -> rusqlite::Result<()> {
        let db = self.db();
        db.execute(
            "INSERT INTO staff_log (at, actor, action, target, detail) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![item.at as i64, item.actor, item.action, item.target, item.detail],
        )?;
        db.execute("DELETE FROM staff_log WHERE id <= (SELECT MAX(id) FROM staff_log) - 5000", [])?;
        Ok(())
    }

    pub fn staff_log(&self, most: u32) -> rusqlite::Result<Vec<LogItem>> {
        let db = self.db();
        let mut query = db.prepare("SELECT at, actor, action, target, detail FROM staff_log ORDER BY id DESC LIMIT ?1")?;
        let rows = query.query_map(params![most], |row| {
            Ok(LogItem {
                at: row.get::<_, i64>(0)? as u64,
                actor: row.get(1)?,
                action: row.get(2)?,
                target: row.get(3)?,
                detail: row.get(4)?,
            })
        })?;
        rows.collect()
    }

    pub fn find_users(&self, text: &str, most: u32) -> rusqlite::Result<Vec<Found>> {
        let db = self.db();
        let text = text.trim().trim_start_matches('@').to_lowercase();
        if text.is_empty() {
            let mut query = db.prepare(&format!("SELECT {FOUND_COLS} FROM users ORDER BY created_at DESC LIMIT ?1"))?;
            let rows = query.query_map(params![most], found_row)?;
            return rows.collect();
        }
        let number = text.parse::<i64>().unwrap_or(-1);
        let like = format!("{}%", text.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
        let mut query = db.prepare(&format!(
            "SELECT {FOUND_COLS} FROM users WHERE handle LIKE ?1 ESCAPE '\\' OR number = ?2 OR id = ?3 ORDER BY handle LIMIT ?4"
        ))?;
        let rows = query.query_map(params![like, number, text, most], found_row)?;
        rows.collect()
    }

    pub fn found(&self, id: &str) -> rusqlite::Result<Option<Found>> {
        self.db().query_row(&format!("SELECT {FOUND_COLS} FROM users WHERE id = ?1"), params![id], found_row).optional()
    }

    pub fn set_disabled(&self, user: &str, disabled: bool, now: u64) -> rusqlite::Result<bool> {
        let db = self.db();
        let changed = if disabled {
            let changed =
                db.execute("UPDATE users SET disabled_at = ?2 WHERE id = ?1 AND disabled_at IS NULL", params![user, now as i64])?;
            db.execute("DELETE FROM sessions WHERE user_id = ?1", params![user])?;
            changed
        } else {
            db.execute("UPDATE users SET disabled_at = NULL WHERE id = ?1 AND disabled_at IS NOT NULL", params![user])?
        };
        Ok(changed > 0)
    }
}

fn own_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Own> {
    let number = |at: usize| row.get::<_, Option<i64>>(at).map(|one| one.map(|value| value.max(0) as u64));
    Ok(Own { rate: number(1)?, daily: number(2)?, per_name: number(3)? })
}

fn open_path(method: &Method, path: &str) -> bool {
    !path.starts_with("/v2/")
        || path.starts_with("/v2/staff/")
        || path.starts_with("/v2/admin/")
        || path.starts_with("/v2/auth/")
        || path == "/v2/app"
        || path == "/v2/keys"
        || path == "/v2/crash"
        || (path == "/v2/me" && method == Method::GET)
}

pub(crate) async fn gate(State(shared): State<Arc<Shared>>, request: Request, next: Next) -> Response {
    if !open_path(request.method(), request.uri().path()) {
        let service = shared.service.lock().expect("service poisoned").clone();
        if service.maintenance {
            return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": "maintenance", "message": service.message }))).into_response();
        }
        if let Some(have) = request.headers().get("x-monolab-app").and_then(|value| value.to_str().ok())
            && older_than(have, &service.min_app)
        {
            return (StatusCode::UPGRADE_REQUIRED, Json(json!({ "error": "update_required", "min": service.min_app }))).into_response();
        }
    }
    next.run(request).await
}

pub(crate) fn load(shared: &Shared) {
    let service = shared.store.service().unwrap_or_else(|error| {
        eprintln!("[accounts] service state: {error}");
        Service::default()
    });
    if let Some(live) = &shared.proxy {
        live.paused.store(service.relay_paused, std::sync::atomic::Ordering::SeqCst);
        for (user, own) in shared.store.own_limits_all().unwrap_or_default() {
            live.set_own(&user, own);
        }
    }
    shared.apps.set_service(service.message_for_apps(), service == Service::default());
    *shared.service.lock().expect("service poisoned") = service;
}

pub struct Staff(Me);

impl FromRequestParts<Arc<Shared>> for Staff {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, shared: &Arc<Shared>) -> Result<Self, Self::Rejection> {
        let me = Me::from_request_parts(parts, shared).await?;
        if !shared.is_admin(&me.user) {
            return Err(ApiError::forbidden("forbidden"));
        }
        if !shared.limits.allow(&format!("staff:{}", me.user.id), 120, 60) {
            return Err(ApiError::slow());
        }
        Ok(Staff(me))
    }
}

type Answer = Result<Json<Value>, ApiError>;

pub(crate) fn routes() -> Router<Arc<Shared>> {
    Router::new()
        .route("/v2/staff/overview", get(overview))
        .route("/v2/staff/users", get(users))
        .route("/v2/staff/users/{id}", get(user_detail))
        .route("/v2/staff/users/{id}/disabled", put(user_disabled))
        .route("/v2/staff/users/{id}/limits", put(user_limits))
        .route("/v2/staff/users/{id}/devices/{device}", delete(user_device))
        .route("/v2/staff/users/{id}/names/{name}", delete(user_name))
        .route("/v2/staff/service", get(service_get).put(service_put))
        .route("/v2/staff/relay/drop", post(relay_drop))
        .route("/v2/staff/log", get(log))
}

fn write_log(shared: &Shared, staff: &Staff, action: &str, target: &str, detail: String) {
    let item = LogItem { at: now(), actor: staff.0.user.handle.clone(), action: action.into(), target: target.into(), detail };
    if let Err(error) = shared.store.add_staff_log(&item) {
        eprintln!("[accounts] staff log: {error}");
    }
}

fn pairs(list: &[(String, u64)]) -> Value {
    Value::Array(list.iter().map(|(key, count)| json!([key, count])).collect())
}

fn defaults() -> crate::proxy::Limits {
    crate::proxy::Limits::from_env()
}

async fn overview(State(shared): State<Arc<Shared>>, _staff: Staff) -> Answer {
    let now = now();
    let stats = shared.store.stats(now)?;
    let names = shared.store.name_stats(now)?;
    let (_, relay_today) = shared.store.proxy_totals(now / DAY)?;
    let (connected, anonymous) = shared.apps.connected();
    let (addon, fork) = shared.apps.updates();
    let proxy = shared.proxy.as_ref().map(|live| {
        json!({
            "apps": live.apps.load(std::sync::atomic::Ordering::SeqCst),
            "players": live.players.load(std::sync::atomic::Ordering::SeqCst),
            "paused": live.paused.load(std::sync::atomic::Ordering::SeqCst),
        })
    });
    Ok(Json(json!({
        "active": { "today": stats.today, "week": stats.week, "month": stats.month },
        "installs": stats.installs,
        "accounts": stats.accounts,
        "devices": stats.devices,
        "connected": connected,
        "anonymous": anonymous,
        "latest": { "addon": addon, "fork": fork },
        "by_app": pairs(&stats.by_app),
        "by_addon": pairs(&stats.by_addon),
        "by_fork": pairs(&stats.by_fork),
        "by_os": pairs(&stats.by_os),
        "by_tab": pairs(&stats.by_tab),
        "names": { "relay": names.relay, "direct": names.direct, "held": names.held, "users": names.users },
        "relay_days": names.days,
        "relay_today": relay_today,
        "proxy": proxy,
    })))
}

fn found_json(shared: &Shared, found: &Found) -> Value {
    let mut value = user_json(&found.user);
    value["created_at"] = json!(found.created_at);
    value["disabled"] = json!(found.disabled);
    value["staff"] = json!(shared.is_admin(&found.user));
    value
}

#[derive(Deserialize)]
struct Search {
    q: Option<String>,
}

async fn users(State(shared): State<Arc<Shared>>, _staff: Staff, Query(search): Query<Search>) -> Answer {
    let text = search.q.unwrap_or_default();
    if text.chars().count() > 64 {
        return Err(ApiError::bad("too_long"));
    }
    let found = shared.store.find_users(&text, FOUND_MOST)?;
    Ok(Json(json!({ "users": found.iter().map(|one| found_json(&shared, one)).collect::<Vec<_>>() })))
}

fn target(shared: &Shared, id: &str) -> Result<Found, ApiError> {
    shared.store.found(id)?.ok_or_else(ApiError::not_found)
}

async fn user_detail(State(shared): State<Arc<Shared>>, _staff: Staff, Path(id): Path<String>) -> Answer {
    let found = target(&shared, &id)?;
    let devices: Vec<Value> = shared
        .store
        .devices_of(&id)?
        .into_iter()
        .map(|one| json!({ "id": one.id, "name": one.name, "kind": one.kind, "created_at": one.created_at, "last_seen": one.last_seen }))
        .collect();
    let names: Vec<Value> = shared
        .store
        .names_of(&id)?
        .into_iter()
        .map(|one| json!({ "name": one.name, "mode": one.mode.as_str(), "port": one.port, "created_at": one.created_at }))
        .collect();
    let teams: Vec<Value> = shared
        .store
        .teams_of(&id)?
        .into_iter()
        .map(|(team, role)| json!({ "id": team.id, "name": team.name, "role": role.as_str() }))
        .collect();
    let own = shared.store.own_limits(&id)?;
    let base = defaults();
    Ok(Json(json!({
        "user": found_json(&shared, &found),
        "devices": devices,
        "names": names,
        "teams": teams,
        "limits": own,
        "defaults": { "rate": base.rate, "daily": base.daily, "per_name": base.per_name },
        "today": shared.store.proxy_bytes(&id, now() / DAY)?,
    })))
}

#[derive(Deserialize)]
struct Disabled {
    disabled: bool,
}

async fn user_disabled(
    State(shared): State<Arc<Shared>>,
    staff: Staff,
    Path(id): Path<String>,
    Json(body): Json<Disabled>,
) -> Result<StatusCode, ApiError> {
    let found = target(&shared, &id)?;
    if found.user.id == staff.0.user.id {
        return Err(ApiError::bad("self"));
    }
    let devices = shared.store.devices_of(&id)?;
    if shared.store.set_disabled(&id, body.disabled, now())? {
        if body.disabled {
            for device in &devices {
                kick(&shared, &device.id);
            }
            if let Some(live) = &shared.proxy {
                live.drop_user(&id);
            }
            teams_changed_for(&shared, &id);
        }
        write_log(&shared, &staff, if body.disabled { "disable" } else { "enable" }, &found.user.handle, String::new());
    }
    Ok(StatusCode::NO_CONTENT)
}

fn limit(value: Option<u64>, most: u64) -> Result<Option<u64>, ApiError> {
    match value {
        Some(one) if one == 0 || one > most => Err(ApiError::bad("bad_limit")),
        other => Ok(other),
    }
}

async fn user_limits(State(shared): State<Arc<Shared>>, staff: Staff, Path(id): Path<String>, Json(body): Json<Own>) -> Answer {
    let found = target(&shared, &id)?;
    let own = Own { rate: limit(body.rate, 1 << 30)?, daily: limit(body.daily, 10 << 40)?, per_name: limit(body.per_name, 1000)? };
    shared.store.set_own_limits(&id, own)?;
    if let Some(live) = &shared.proxy {
        live.set_own(&id, own);
    }
    let show = |value: Option<u64>| value.map_or_else(|| "default".to_string(), |one| one.to_string());
    write_log(
        &shared,
        &staff,
        "limits",
        &found.user.handle,
        format!("rate={} daily={} per_name={}", show(own.rate), show(own.daily), show(own.per_name)),
    );
    Ok(Json(json!({ "limits": own })))
}

async fn user_device(
    State(shared): State<Arc<Shared>>,
    staff: Staff,
    Path((id, device)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let found = target(&shared, &id)?;
    let name = shared.store.devices_of(&id)?.into_iter().find(|one| one.id == device).map(|one| one.name);
    if !shared.store.revoke_device(&id, &device, now())? {
        return Err(ApiError::not_found());
    }
    kick(&shared, &device);
    teams_changed_for(&shared, &id);
    write_log(&shared, &staff, "revoke_device", &found.user.handle, name.unwrap_or(device));
    Ok(StatusCode::NO_CONTENT)
}

async fn user_name(
    State(shared): State<Arc<Shared>>,
    staff: Staff,
    Path((id, name)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let found = target(&shared, &id)?;
    let name = super::names::name_ok(&name).map_err(ApiError::bad)?;
    let held = shared.store.name(&name)?.filter(|one| one.user == id).ok_or_else(ApiError::not_found)?;
    if let Some(dns) = shared.dns.clone()
        && held.mode == super::names::Mode::Direct
        && let Err(error) = dns.clear(&name).await
    {
        eprintln!("[names] {name}: {error}");
        return Err(ApiError::new(StatusCode::BAD_GATEWAY, "dns_failed"));
    }
    shared.store.release_name(&id, &name, now())?;
    write_log(&shared, &staff, "release_name", &found.user.handle, name);
    Ok(StatusCode::NO_CONTENT)
}

async fn service_get(State(shared): State<Arc<Shared>>, _staff: Staff) -> Answer {
    let service = shared.service.lock().expect("service poisoned").clone();
    Ok(Json(json!({ "service": service })))
}

fn clean(text: &str, most: usize) -> Result<String, ApiError> {
    let text = text.trim();
    if text.chars().count() > most || text.chars().any(|letter| letter.is_control() && letter != '\n') {
        return Err(ApiError::bad("too_long"));
    }
    Ok(text.to_string())
}

async fn service_put(State(shared): State<Arc<Shared>>, staff: Staff, Json(body): Json<Service>) -> Answer {
    let min_app = clean(&body.min_app, 32)?;
    if !min_app.is_empty() && version_parts(&min_app).is_none() {
        return Err(ApiError::bad("bad_version"));
    }
    let next = Service {
        maintenance: body.maintenance,
        message: clean(&body.message, MESSAGE_MAX)?,
        relay_paused: body.relay_paused,
        min_app,
        notice: clean(&body.notice, NOTICE_MAX)?,
    };
    let before = shared.service.lock().expect("service poisoned").clone();
    shared.store.set_service(&next)?;
    if let Some(live) = &shared.proxy {
        live.paused.store(next.relay_paused, std::sync::atomic::Ordering::SeqCst);
    }
    *shared.service.lock().expect("service poisoned") = next.clone();
    shared.apps.set_service(next.message_for_apps(), next == Service::default());
    let mut changes = Vec::new();
    if before.maintenance != next.maintenance {
        changes.push(format!("maintenance={}", next.maintenance));
    }
    if before.message != next.message {
        changes.push("message".to_string());
    }
    if before.relay_paused != next.relay_paused {
        changes.push(format!("relay_paused={}", next.relay_paused));
    }
    if before.min_app != next.min_app {
        changes.push(format!("min_app={}", if next.min_app.is_empty() { "none" } else { &next.min_app }));
    }
    if before.notice != next.notice {
        changes.push("notice".to_string());
    }
    if !changes.is_empty() {
        write_log(&shared, &staff, "service", "", changes.join(" "));
    }
    Ok(Json(json!({ "service": next })))
}

async fn relay_drop(State(shared): State<Arc<Shared>>, staff: Staff) -> Result<StatusCode, ApiError> {
    let Some(live) = &shared.proxy else { return Err(ApiError::new(StatusCode::CONFLICT, "no_relay")) };
    live.drop_all();
    write_log(&shared, &staff, "relay_drop", "", String::new());
    Ok(StatusCode::NO_CONTENT)
}

async fn log(State(shared): State<Arc<Shared>>, _staff: Staff) -> Answer {
    let items: Vec<Value> = shared
        .store
        .staff_log(LOG_MOST)?
        .into_iter()
        .map(|one| json!({ "at": one.at, "actor": one.actor, "action": one.action, "target": one.target, "detail": one.detail }))
        .collect();
    Ok(Json(json!({ "items": items })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions() {
        assert!(older_than("1.1.0", "1.2.0"));
        assert!(older_than("1.1", "1.1.1"));
        assert!(!older_than("1.2.0", "1.2"));
        assert!(!older_than("2.0.0-beta.1", "1.9.9"));
        assert!(!older_than("anything", ""));
        assert!(older_than("junk", "1.0.0"));
        assert_eq!(version_parts("v1.4.2"), Some(vec![1, 4, 2]));
        assert_eq!(version_parts("1.x"), None);
    }

    #[test]
    fn paths() {
        assert!(open_path(&Method::GET, "/v2/me"));
        assert!(!open_path(&Method::PATCH, "/v2/me"));
        assert!(open_path(&Method::PUT, "/v2/staff/service"));
        assert!(open_path(&Method::POST, "/v2/admin/notify-updates"));
        assert!(!open_path(&Method::POST, "/v2/teams"));
        assert!(open_path(&Method::GET, "/admin"));
    }
}
