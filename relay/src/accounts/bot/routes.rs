use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde::Deserialize;
use serde_json::{Value, json};

use super::words::{self, Lang};
use super::{Bot, CODE_SECS, links_changed, post};
use crate::accounts::Shared;
use crate::accounts::http::{ApiError, Me};
use crate::accounts::util::now;

fn bot_of(shared: &Shared) -> Result<Arc<Bot>, ApiError> {
    shared.bot.clone().ok_or(ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "bot_off"))
}

pub(crate) async fn list(State(shared): State<Arc<Shared>>, me: Me) -> Result<Json<Value>, ApiError> {
    let invite = shared.bot.as_ref().and_then(|bot| bot.invite_url());
    let links: Vec<Value> = shared
        .store
        .links_of(&me.user.id)?
        .into_iter()
        .map(|one| {
            json!({
                "channel": one.channel,
                "guild": one.guild,
                "serverId": one.server_id,
                "name": one.name,
                "anyoneStart": one.anyone_start,
                "here": one.device == me.device,
            })
        })
        .collect();
    Ok(Json(json!({ "on": invite.is_some(), "invite": invite, "links": links })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodeBody {
    server_id: String,
    name: String,
    #[serde(default)]
    lang: String,
}

pub(crate) async fn code(State(shared): State<Arc<Shared>>, me: Me, Json(body): Json<CodeBody>) -> Result<Json<Value>, ApiError> {
    let bot = bot_of(&shared)?;
    if !shared.limits.allow(&format!("discord-code:{}", me.user.id), 10, 60) {
        return Err(ApiError::slow());
    }
    let name = words::plain(&body.name, 60);
    if body.server_id.is_empty() || body.server_id.len() > 128 || name.is_empty() {
        return Err(ApiError::bad("bad_server"));
    }
    let now = now();
    let code = bot.new_code(&me.user.id, &me.device, &body.server_id, &name, Lang::of(&body.lang), now);
    Ok(Json(json!({ "code": code, "expires": now + CODE_SECS })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChangeBody {
    anyone_start: bool,
}

pub(crate) async fn change(
    State(shared): State<Arc<Shared>>,
    me: Me,
    Path(channel): Path<String>,
    Json(body): Json<ChangeBody>,
) -> Result<StatusCode, ApiError> {
    if !shared.store.set_link_start(&me.user.id, &channel, body.anyone_start)? {
        return Err(ApiError::not_found());
    }
    links_changed(&shared, &me.user.id);
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn remove(State(shared): State<Arc<Shared>>, me: Me, Path(channel): Path<String>) -> Result<StatusCode, ApiError> {
    shared.store.link_in(&channel)?.filter(|one| one.user == me.user.id).ok_or_else(ApiError::not_found)?;
    shared.store.drop_link(&channel)?;
    links_changed(&shared, &me.user.id);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub(crate) struct Said {
    kind: String,
    #[serde(default)]
    who: String,
    #[serde(default)]
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SayBody {
    server_id: String,
    lines: Vec<Said>,
}

pub(crate) async fn say(State(shared): State<Arc<Shared>>, me: Me, Json(body): Json<SayBody>) -> Result<StatusCode, ApiError> {
    let bot = bot_of(&shared)?;
    let link = shared.store.link_of(&me.device, &body.server_id)?.filter(|one| one.user == me.user.id).ok_or_else(ApiError::not_found)?;
    if !shared.limits.allow(&format!("discord-say:{}", link.channel), 60, 60) {
        return Err(ApiError::slow());
    }
    let lang = Lang::of(&link.lang);
    let lines: Vec<String> =
        body.lines.iter().take(40).filter_map(|one| words::line(lang, &link.name, &one.kind, &one.who, &one.text)).collect();
    for text in words::pack(&lines) {
        match post(&shared, &bot, &link, &text).await {
            Ok(()) => {}
            Err(404) => return Err(ApiError::not_found()),
            Err(403) => return Err(ApiError::forbidden("no_access")),
            Err(_) => return Err(ApiError::new(StatusCode::BAD_GATEWAY, "discord")),
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub(crate) struct AnswerBody {
    id: String,
    answer: Value,
}

pub(crate) async fn answer(State(shared): State<Arc<Shared>>, me: Me, Json(body): Json<AnswerBody>) -> Result<StatusCode, ApiError> {
    if !bot_of(&shared)?.answered(&me.device, &body.id, body.answer) {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}
