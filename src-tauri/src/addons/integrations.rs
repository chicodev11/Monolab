#[derive(Debug, Clone, PartialEq)]
pub enum Yaml {
    Map(Vec<(String, Yaml)>),
    List(Vec<String>),
    Scalar(String),
}

impl Yaml {
    pub fn get(&self, key: &str) -> Option<&Yaml> {
        match self {
            Yaml::Map(items) => items.iter().find(|(name, _)| name == key).map(|(_, value)| value),
            _ => None,
        }
    }

    pub fn text(&self, key: &str) -> Option<String> {
        match self.get(key)? {
            Yaml::Scalar(value) => Some(value.clone()),
            _ => None,
        }
    }
}

fn unquote(raw: &str) -> String {
    let raw = raw.trim();
    if raw.len() >= 2 && ((raw.starts_with('\'') && raw.ends_with('\'')) || (raw.starts_with('"') && raw.ends_with('"'))) {
        return raw[1..raw.len() - 1].replace("''", "'");
    }
    raw.to_string()
}

fn strip_comment(line: &str) -> &str {
    let mut quote = None;
    for (at, c) in line.char_indices() {
        match (quote, c) {
            (None, '\'' | '"') => quote = Some(c),
            (Some(open), _) if c == open => quote = None,
            (None, '#') if at == 0 || line[..at].ends_with(' ') => return &line[..at],
            _ => {}
        }
    }
    line
}

pub fn parse(text: &str) -> Yaml {
    let lines: Vec<(usize, String)> = text
        .lines()
        .map(strip_comment)
        .filter(|line| !line.trim().is_empty() && line.trim() != "---")
        .map(|line| (line.len() - line.trim_start().len(), line.trim().to_string()))
        .collect();
    let mut at = 0;
    block(&lines, &mut at, 0)
}

fn block(lines: &[(usize, String)], at: &mut usize, indent: usize) -> Yaml {
    if lines.get(*at).is_some_and(|line| line.1.starts_with("- ") || line.1 == "-") {
        let mut items = Vec::new();
        let own = lines[*at].0;
        while *at < lines.len() && lines[*at].0 == own && lines[*at].1.starts_with('-') {
            items.push(unquote(lines[*at].1.trim_start_matches('-')));
            *at += 1;
            while *at < lines.len() && lines[*at].0 > own {
                *at += 1;
            }
        }
        return Yaml::List(items);
    }
    let mut items = Vec::new();
    while *at < lines.len() {
        let (own, line) = &lines[*at];
        if *own < indent {
            break;
        }
        let Some((key, rest)) = split_key(line) else {
            *at += 1;
            continue;
        };
        *at += 1;
        let rest = rest.trim();
        if rest.is_empty() {
            let deeper = lines.get(*at).map(|next| next.0).filter(|next| *next > *own || lines[*at].1.starts_with('-'));
            match deeper {
                Some(next) => items.push((key, block(lines, at, next))),
                None => items.push((key, Yaml::Scalar(String::new()))),
            }
        } else if rest.starts_with('[') && rest.ends_with(']') {
            let inner = &rest[1..rest.len() - 1];
            let list = inner.split(',').map(unquote).filter(|one| !one.is_empty()).collect();
            items.push((key, Yaml::List(list)));
        } else if rest == "{}" {
            items.push((key, Yaml::Map(Vec::new())));
        } else {
            items.push((key, Yaml::Scalar(unquote(rest))));
        }
    }
    Yaml::Map(items)
}

fn split_key(line: &str) -> Option<(String, &str)> {
    if let Some(quoted) = line.strip_prefix('\'').or_else(|| line.strip_prefix('"')) {
        let close = quoted.find(['\'', '"'])?;
        let rest = quoted[close + 1..].strip_prefix(':')?;
        return Some((quoted[..close].to_string(), rest));
    }
    let colon = line.find(": ").or_else(|| line.strip_suffix(':').map(|head| head.len()))?;
    Some((line[..colon].trim().to_string(), line.get(colon + 1..).unwrap_or("")))
}

pub fn set_top_level(text: &str, key: &str, value: &str) -> Option<String> {
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut found = false;
    let lines: Vec<String> = text
        .split(newline)
        .map(|line| {
            if !found && line.starts_with(&format!("{key}:")) {
                found = true;
                format!("{key}: {value}")
            } else {
                line.to_string()
            }
        })
        .collect();
    found.then(|| lines.join(newline))
}

#[derive(serde::Serialize, specta::Type, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Integrations {
    pub essentials: bool,
    pub luckperms: String,
    pub extensions: Vec<String>,
}

#[derive(serde::Serialize, specta::Type, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LpPermission {
    pub node: String,
    pub value: bool,
    pub context: String,
    pub temporary: bool,
}

#[derive(serde::Serialize, specta::Type, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LpGroup {
    pub name: String,
    pub weight: Option<i32>,
    pub prefix: String,
    pub parents: Vec<String>,
    pub permissions: Vec<LpPermission>,
}

#[derive(serde::Serialize, specta::Type, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LpUser {
    pub uuid: String,
    pub name: String,
    pub primary: String,
    pub groups: Vec<String>,
    pub permissions: u32,
    pub own: Vec<LpPermission>,
}

#[derive(serde::Serialize, specta::Type, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LpTrack {
    pub name: String,
    pub groups: Vec<String>,
}

#[derive(serde::Serialize, specta::Type, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LuckPermsData {
    pub command: String,
    pub groups: Vec<LpGroup>,
    pub users: Vec<LpUser>,
    pub tracks: Vec<LpTrack>,
}

fn context_text(value: Option<&serde_json::Value>) -> String {
    let mut pairs: Vec<String> = Vec::new();
    match value {
        Some(serde_json::Value::Object(map)) => {
            for (key, value) in map {
                match value {
                    serde_json::Value::Array(all) => {
                        pairs.extend(all.iter().filter_map(|one| one.as_str()).map(|one| format!("{key}={one}")))
                    }
                    other => pairs.push(format!("{key}={}", other.as_str().unwrap_or(&other.to_string()))),
                }
            }
        }
        Some(serde_json::Value::Array(all)) => {
            for one in all {
                if let (Some(key), Some(value)) = (one.get("key").and_then(|v| v.as_str()), one.get("value").and_then(|v| v.as_str())) {
                    pairs.push(format!("{key}={value}"));
                }
            }
        }
        _ => {}
    }
    pairs.sort();
    pairs.join(", ")
}

struct Nodes {
    parents: Vec<String>,
    weight: Option<i32>,
    prefix: (i32, String),
    permissions: Vec<LpPermission>,
}

fn nodes(list: Option<&serde_json::Value>) -> Nodes {
    let mut out = Nodes { parents: Vec::new(), weight: None, prefix: (i32::MIN, String::new()), permissions: Vec::new() };
    for node in list.and_then(|v| v.as_array()).into_iter().flatten() {
        let Some(key) = node.get("key").and_then(|v| v.as_str()) else { continue };
        let value = node.get("value").and_then(|v| v.as_bool()).unwrap_or(true);
        let context = context_text(node.get("context"));
        if let Some(group) = key.strip_prefix("group.") {
            if value && context.is_empty() {
                out.parents.push(group.to_string());
            }
        } else if let Some(weight) = key.strip_prefix("weight.") {
            out.weight = weight.parse().ok();
        } else if let Some(rest) = key.strip_prefix("prefix.") {
            if let Some((priority, text)) = rest.split_once('.') {
                let priority = priority.parse().unwrap_or(0);
                if priority > out.prefix.0 {
                    out.prefix = (priority, text.to_string());
                }
            }
        } else if !["suffix.", "meta.", "displayname."].iter().any(|skip| key.starts_with(skip)) {
            out.permissions.push(LpPermission {
                node: key.to_string(),
                value,
                context,
                temporary: node.get("expiry").is_some_and(|v| !v.is_null()),
            });
        }
    }
    out.permissions.sort_by(|left, right| left.node.cmp(&right.node));
    out
}

pub fn luckperms(json: &str, command: &str) -> Result<LuckPermsData, String> {
    let root: serde_json::Value = serde_json::from_str(json).map_err(|error| format!("Could not read the LuckPerms export: {error}"))?;
    let mut groups: Vec<LpGroup> = root
        .get("groups")
        .and_then(|v| v.as_object())
        .map(|all| {
            all.iter()
                .map(|(name, group)| {
                    let read = nodes(group.get("nodes"));
                    LpGroup {
                        name: name.clone(),
                        weight: read.weight,
                        prefix: read.prefix.1,
                        parents: read.parents,
                        permissions: read.permissions,
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    groups.sort_by(|left, right| right.weight.unwrap_or(0).cmp(&left.weight.unwrap_or(0)).then(left.name.cmp(&right.name)));
    let mut users: Vec<LpUser> = root
        .get("users")
        .and_then(|v| v.as_object())
        .map(|all| {
            all.iter()
                .map(|(uuid, user)| {
                    let read = nodes(user.get("nodes"));
                    LpUser {
                        uuid: uuid.clone(),
                        name: user.get("username").and_then(|v| v.as_str()).unwrap_or(uuid).to_string(),
                        primary: user.get("primaryGroup").and_then(|v| v.as_str()).unwrap_or("default").to_string(),
                        groups: read.parents,
                        permissions: read.permissions.len() as u32,
                        own: read.permissions,
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    users.sort_by_key(|one| one.name.to_lowercase());
    let tracks = root
        .get("tracks")
        .and_then(|v| v.as_object())
        .map(|all| {
            all.iter()
                .map(|(name, track)| LpTrack {
                    name: name.clone(),
                    groups: track
                        .get("groups")
                        .and_then(|v| v.as_array())
                        .map(|list| list.iter().filter_map(|one| one.as_str().map(str::to_owned)).collect())
                        .unwrap_or_default(),
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(LuckPermsData { command: command.to_string(), groups, users, tracks })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sets_only_the_top_level_key() {
        let changed = set_top_level("a: 1\r\nteleport-delay: 3\r\nnested:\r\n  teleport-delay: 9\r\n", "teleport-delay", "5").unwrap();
        assert_eq!(changed, "a: 1\r\nteleport-delay: 5\r\nnested:\r\n  teleport-delay: 9\r\n");
    }

    #[test]
    fn reads_luckperms_export() {
        let json = r#"{"metadata":{},"groups":{"default":{"nodes":[{"type":"permission","key":"essentials.home","value":true}]},"admin":{"nodes":[{"key":"weight.100","value":true},{"key":"prefix.100.&c[Admin] ","value":true},{"key":"group.default","value":true},{"key":"*","value":true},{"key":"essentials.fly","value":false,"context":{"world":["world_nether"]},"expiry":1999999999}]}},"tracks":{"staff":{"groups":["default","admin"]}},"users":{"u1":{"username":"steve","primaryGroup":"admin","nodes":[{"key":"group.admin","value":true}]}}}"#;
        let read = luckperms(json, "lp").unwrap();
        assert_eq!(read.groups[0].name, "admin");
        assert_eq!(read.groups[0].weight, Some(100));
        assert_eq!(read.groups[0].prefix, "&c[Admin] ");
        assert_eq!(read.groups[0].parents, vec!["default"]);
        assert_eq!(
            read.groups[0].permissions[1],
            LpPermission { node: "essentials.fly".into(), value: false, context: "world=world_nether".into(), temporary: true }
        );
        assert_eq!(read.users[0].groups, vec!["admin"]);
        assert_eq!(read.tracks[0].groups, vec!["default", "admin"]);
    }
}
