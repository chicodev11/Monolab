use crate::addons::integrations::{parse, Yaml};

#[derive(serde::Serialize, specta::Type, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Extension {
    pub folder: String,
    pub name: String,
    pub settings: Vec<ExtSetting>,
    pub actions: Vec<ExtAction>,
    pub status: Vec<ExtStatus>,
    pub problem: String,
}

#[derive(serde::Serialize, specta::Type, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExtSetting {
    pub label: String,
    pub kind: String,
    pub options: Vec<String>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub hint: String,
    pub file: String,
    pub key: String,
    pub value: Option<String>,
}

#[derive(serde::Serialize, specta::Type, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExtAction {
    pub label: String,
    pub command: String,
    pub call: bool,
    pub args: Vec<ExtArg>,
    pub confirm: String,
}

#[derive(serde::Serialize, specta::Type, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExtArg {
    pub name: String,
    pub label: String,
    pub kind: String,
}

#[derive(serde::Serialize, specta::Type, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExtStatus {
    pub label: String,
    pub unit: String,
    pub value: Option<String>,
}

fn format_of(file: &str) -> &'static str {
    match file.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()).as_deref() {
        Some("yml" | "yaml") => "yaml",
        Some("json" | "json5") => "json",
        Some("toml") => "toml",
        Some("properties" | "cfg" | "conf") => "properties",
        _ => "",
    }
}

pub fn from_api(json: &str, now_ms: u64) -> Vec<Extension> {
    let Ok(root) = serde_json::from_str::<serde_json::Value>(json) else { return Vec::new() };
    let at = root.get("at").and_then(|v| v.as_u64()).unwrap_or(0);
    if now_ms.saturating_sub(at) > 120_000 {
        return Vec::new();
    }
    let text = |value: &serde_json::Value, key: &str| value.get(key).and_then(|v| v.as_str()).unwrap_or("").to_string();
    root.get("owners")
        .and_then(|v| v.as_object())
        .map(|owners| {
            owners
                .iter()
                .map(|(owner, data)| {
                    let list = |key: &str| data.get(key).and_then(|v| v.as_array()).cloned().unwrap_or_default();
                    Extension {
                        folder: format!("api:{owner}"),
                        name: owner.clone(),
                        settings: Vec::new(),
                        status: list("status")
                            .iter()
                            .map(|one| ExtStatus { label: text(one, "label"), unit: text(one, "unit"), value: Some(text(one, "value")) })
                            .collect(),
                        actions: list("actions")
                            .iter()
                            .filter(|one| !text(one, "label").is_empty())
                            .map(|one| ExtAction {
                                label: text(one, "label"),
                                command: String::new(),
                                call: true,
                                args: one
                                    .get("args")
                                    .and_then(|v| v.as_array())
                                    .map(|args| {
                                        args.iter()
                                            .map(|arg| ExtArg {
                                                name: text(arg, "name"),
                                                label: text(arg, "label"),
                                                kind: match text(arg, "type").as_str() {
                                                    "player" => "player".into(),
                                                    "number" => "number".into(),
                                                    _ => "text".into(),
                                                },
                                            })
                                            .collect()
                                    })
                                    .unwrap_or_default(),
                                confirm: String::new(),
                            })
                            .collect(),
                        problem: String::new(),
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}

fn scalar(value: &serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::String(text) => Some(text.clone()),
        serde_json::Value::Number(number) => Some(number.to_string()),
        serde_json::Value::Bool(flag) => Some(flag.to_string()),
        _ => None,
    }
}

pub fn value_at(file: &str, text: &str, key: &str) -> Option<String> {
    let path: Vec<&str> = key.split('.').collect();
    match format_of(file) {
        "yaml" => {
            let mut node = parse(text);
            for part in &path {
                node = node.get(part)?.clone();
            }
            match node {
                Yaml::Scalar(value) => Some(value),
                _ => None,
            }
        }
        "json" => {
            let mut node: serde_json::Value = serde_json::from_str(text).ok()?;
            for part in &path {
                node = node.get(part)?.clone();
            }
            scalar(&node)
        }
        "toml" => {
            let doc = text.parse::<toml_edit::DocumentMut>().ok()?;
            let mut item = doc.as_item();
            for part in &path {
                item = item.get(part)?;
            }
            let value = item.as_value()?;
            match value {
                toml_edit::Value::String(text) => Some(text.value().clone()),
                other => {
                    let mut bare = other.clone();
                    bare.decor_mut().clear();
                    Some(bare.to_string())
                }
            }
        }
        "properties" => text.lines().find_map(|line| {
            let (name, value) = line.split_once('=')?;
            (name.trim() == key).then(|| value.trim().to_string())
        }),
        _ => None,
    }
}

fn yaml_scalar(kind: &str, value: &str) -> String {
    let plain = kind == "number"
        || kind == "bool"
        || (!value.is_empty()
            && value.chars().all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.' | ' '))
            && !value.starts_with(' ')
            && !value.ends_with(' '));
    if plain {
        value.to_string()
    } else {
        format!("'{}'", value.replace('\'', "''"))
    }
}

pub fn set_at(file: &str, text: &str, key: &str, kind: &str, value: &str) -> Result<String, String> {
    let cannot = || "The value couldn't be changed safely in this file. Edit it in the Files tab.".to_string();
    let path: Vec<&str> = key.split('.').collect();
    let changed = match format_of(file) {
        "yaml" => set_yaml(text, &path, &yaml_scalar(kind, value)).ok_or_else(cannot)?,
        "json" => {
            let leaf = path.last().copied().unwrap_or(key);
            let needle = format!("\"{leaf}\"");
            if text.matches(&needle).count() != 1 {
                return Err(cannot());
            }
            let at = text.find(&needle).ok_or_else(cannot)? + needle.len();
            let rest = &text[at..];
            let colon = rest.find(':').ok_or_else(cannot)?;
            let start = at + colon + 1 + (rest[colon + 1..].len() - rest[colon + 1..].trim_start().len());
            let tail = &text[start..];
            let end = if tail.starts_with('"') {
                let mut escaped = false;
                let mut close = None;
                for (offset, c) in tail.char_indices().skip(1) {
                    match (escaped, c) {
                        (true, _) => escaped = false,
                        (false, '\\') => escaped = true,
                        (false, '"') => {
                            close = Some(offset + 1);
                            break;
                        }
                        _ => {}
                    }
                }
                start + close.ok_or_else(cannot)?
            } else {
                start + tail.find([',', '}', '\n', '\r', ']']).unwrap_or(tail.len())
            };
            let literal = if kind == "number" || kind == "bool" {
                value.to_string()
            } else {
                serde_json::to_string(value).map_err(|error| error.to_string())?
            };
            let mut out = text.to_string();
            out.replace_range(start..end.min(text.len()), &literal);
            out
        }
        "toml" => {
            let mut doc = text.parse::<toml_edit::DocumentMut>().map_err(|_| cannot())?;
            let (leaf, parents) = path.split_last().ok_or_else(cannot)?;
            let mut table = doc.as_table_mut() as &mut dyn toml_edit::TableLike;
            for part in parents {
                table = table.get_mut(part).and_then(|item| item.as_table_like_mut()).ok_or_else(cannot)?;
            }
            let item = match kind {
                "number" if value.contains('.') => toml_edit::value(value.parse::<f64>().map_err(|_| cannot())?),
                "number" => toml_edit::value(value.parse::<i64>().map_err(|_| cannot())?),
                "bool" => toml_edit::value(value == "true"),
                _ => toml_edit::value(value),
            };
            let slot = table.get_mut(leaf).ok_or_else(cannot)?;
            let decor = slot.as_value().map(|old| old.decor().clone());
            *slot = item;
            if let (Some(decor), Some(fresh)) = (decor, slot.as_value_mut()) {
                *fresh.decor_mut() = decor;
            }
            doc.to_string()
        }
        "properties" => {
            let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
            let mut found = false;
            let lines: Vec<String> = text
                .split(newline)
                .map(|line| match line.split_once('=') {
                    Some((name, _)) if !found && name.trim() == key => {
                        found = true;
                        format!("{}={value}", name.trim_end())
                    }
                    _ => line.to_string(),
                })
                .collect();
            if !found {
                return Err(cannot());
            }
            lines.join(newline)
        }
        _ => return Err(cannot()),
    };
    if value_at(file, &changed, key).as_deref() != Some(value) {
        return Err(cannot());
    }
    Ok(changed)
}

fn set_yaml(text: &str, path: &[&str], literal: &str) -> Option<String> {
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<String> = text.split(newline).map(str::to_owned).collect();
    let mut depth = 0;
    let mut indent: Option<usize> = None;
    let mut parent_indent: Option<usize> = None;
    for line in lines.iter_mut() {
        let trimmed = line.trim_start();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let own = line.len() - trimmed.len();
        if let Some(parent) = parent_indent {
            if own <= parent {
                return None;
            }
        }
        if indent.is_none() {
            indent = Some(own);
        }
        if indent.is_some_and(|wanted| own != wanted) {
            continue;
        }
        let name = path[depth];
        let matches = trimmed.strip_prefix(name).is_some_and(|rest| rest.starts_with(':'))
            || trimmed.strip_prefix(&format!("'{name}'")).is_some_and(|rest| rest.starts_with(':'))
            || trimmed.strip_prefix(&format!("\"{name}\"")).is_some_and(|rest| rest.starts_with(':'));
        if !matches {
            continue;
        }
        if depth + 1 == path.len() {
            let colon = own + trimmed.find(':')?;
            let comment = trimmed.find(" #").map(|at| trimmed[at..].to_string()).unwrap_or_default();
            *line = format!("{}: {literal}{comment}", &line[..colon]);
            return Some(lines.join(newline));
        }
        parent_indent = Some(own);
        indent = None;
        depth += 1;
        continue;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changes_values_in_place() {
        let yaml = "# top\r\neconomy:\r\n  start: 100 # coins\r\n  name: shop\r\nstart: 5\r\n";
        assert_eq!(
            set_at("c.yml", yaml, "economy.start", "number", "250").unwrap(),
            "# top\r\neconomy:\r\n  start: 250 # coins\r\n  name: shop\r\nstart: 5\r\n"
        );
        assert_eq!(
            set_at("c.yml", yaml, "economy.name", "text", "big: shop").unwrap(),
            "# top\r\neconomy:\r\n  start: 100 # coins\r\n  name: 'big: shop'\r\nstart: 5\r\n"
        );
        let json = "{\n  \"a\": {\"limit\": 5, \"title\": \"Hi \\\"x\\\"\"}\n}";
        assert_eq!(set_at("c.json", json, "a.limit", "number", "7").unwrap(), "{\n  \"a\": {\"limit\": 7, \"title\": \"Hi \\\"x\\\"\"}\n}");
        assert_eq!(set_at("c.json", json, "a.title", "text", "Yo").unwrap(), "{\n  \"a\": {\"limit\": 5, \"title\": \"Yo\"}\n}");
        let toml = "# keep\n[general]\nlimit = 3 # c\n";
        assert_eq!(set_at("c.toml", toml, "general.limit", "number", "9").unwrap(), "# keep\n[general]\nlimit = 9 # c\n");
        assert_eq!(set_at("c.properties", "a=1\nb=2\n", "b", "number", "3").unwrap(), "a=1\nb=3\n");
        assert!(set_at("c.yml", yaml, "economy.missing", "number", "1").is_err());
    }
}
