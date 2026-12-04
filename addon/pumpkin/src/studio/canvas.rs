use pumpkin_plugin_api::java_dialog::DialogBody;
use pumpkin_plugin_api::java_dialogs::DialogMessage;
use pumpkin_plugin_api::text::TextComponent;
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;
use studio_format::canvas;
use studio_format::glyphs::Glyphs;
use studio_format::mini;

pub const CLICK_MARK: char = 'c';

struct Loaded {
    file: PathBuf,
    stamp: Option<(SystemTime, u64)>,
    table: Arc<Glyphs>,
}

fn state() -> &'static Mutex<Option<Loaded>> {
    static STATE: OnceLock<Mutex<Option<Loaded>>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(None))
}

pub fn load(root: &Path) {
    let file = root.join("pack").join("glyphs.json");
    let stamp = std::fs::metadata(&file).ok().and_then(|meta| Some((meta.modified().ok()?, meta.len())));
    let mut held = state().lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if held.as_ref().is_some_and(|one| one.file == file && one.stamp == stamp) {
        return;
    }
    let table = stamp.and_then(|_| std::fs::read_to_string(&file).ok()).map(|text| Glyphs::parse(&text)).unwrap_or_default();
    *held = Some(Loaded { file, stamp, table: Arc::new(table) });
}

pub fn glyphs() -> Arc<Glyphs> {
    state().lock().unwrap_or_else(std::sync::PoisonError::into_inner).as_ref().map(|one| one.table.clone()).unwrap_or_default()
}

pub fn swap(text: &str) -> String {
    glyphs().swap(text)
}

pub fn font_problem(id: &str) -> Option<String> {
    glyphs().problems.get(id).cloned()
}

pub fn problem(data: &Map<String, Value>) -> Option<String> {
    if let Some(text) = canvas::variables_problem(data) {
        return Some(text);
    }
    let canvas = canvas::canvas_of(data)?;
    let table = glyphs();
    let known = (!table.by_name.is_empty()).then_some(table.as_ref());
    canvas::problem(canvas, known)
}

pub fn after(data: &Map<String, Value>) -> Option<&'static str> {
    canvas::canvas_of(data).map(canvas::after)
}

pub fn body(
    id: &str,
    data: &Map<String, Value>,
    mut fill: impl FnMut(&str) -> String,
    allowed: impl Fn(&Map<String, Value>) -> bool,
    hidden: HashSet<usize>,
    pressed: Option<usize>,
) -> Option<DialogBody> {
    let canvas = canvas::canvas_of(data)?;
    let table = glyphs();
    let options = canvas::Options { shadow_off: true, hidden, pressed };
    let drawn = canvas::render_with(
        canvas,
        &table,
        |text| {
            let filled = table.swap(&fill(text));
            (mini::to_json(&filled), mini::plain(&filled))
        },
        |at, one| allowed(one).then(|| json!({ "action": "custom", "id": format!("{}:dialog/{id}/{CLICK_MARK}{at}", super::play::TAG) })),
        &options,
    )
    .ok()?;
    let contents = TextComponent::from_json(&drawn.content.to_string()).ok()?;
    Some(DialogBody::Message(DialogMessage { contents, width: Some(drawn.width.clamp(1, 1024) as u32) }))
}

pub fn clicked(data: &Map<String, Value>, at: &str) -> Option<(usize, Map<String, Value>)> {
    let index: usize = at.strip_prefix(CLICK_MARK)?.parse().ok()?;
    let canvas = canvas::canvas_of(data)?;
    let one = canvas::elements(canvas).into_iter().nth(index)?;
    matches!(one.get("type").and_then(Value::as_str), Some("button" | "area")).then_some((index, one))
}

pub fn conditions(data: &Map<String, Value>) -> Vec<(usize, Value)> {
    let Some(canvas) = canvas::canvas_of(data) else { return Vec::new() };
    canvas::elements(canvas)
        .into_iter()
        .enumerate()
        .take(canvas::MOST_ELEMENTS)
        .filter_map(|(at, one)| {
            one.get("if").filter(|value| value.as_array().is_some_and(|list| !list.is_empty())).map(|value| (at, value.clone()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clicks_name_their_element() {
        let data: Map<String, Value> = serde_json::from_str(r#"{"layout":"canvas","canvas":{"elements":[{"type":"image","glyph":"bg"},{"type":"button","glyph":"buy","actions":[{"type":"message","text":"hi"}]}]}}"#).unwrap();
        assert!(clicked(&data, "c1").is_some_and(|(at, one)| at == 1 && one.contains_key("actions")));
        assert!(clicked(&data, "c0").is_none());
        assert!(clicked(&data, "1").is_none());
        assert!(clicked(&data, "c9").is_none());
    }

    #[test]
    fn wide_canvases_fit() {
        let data: Map<String, Value> = serde_json::from_str(r#"{"layout":"canvas","canvas":{"width":250,"elements":[]}}"#).unwrap();
        assert_eq!(problem(&data), None);
        let fits: Map<String, Value> = serde_json::from_str(r#"{"layout":"canvas","canvas":{"width":180,"elements":[]}}"#).unwrap();
        assert_eq!(problem(&fits), None);
        let list: Map<String, Value> = serde_json::from_str(r#"{"title":"x"}"#).unwrap();
        assert_eq!(problem(&list), None);
    }
}
