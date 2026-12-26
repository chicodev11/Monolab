use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::app::locks::LockExt;

const FRESH: Duration = Duration::from_secs(600);

#[derive(Default)]
pub(super) struct Answers(Mutex<Option<HashMap<String, (Instant, Value)>>>);

impl Answers {
    pub(super) const fn new() -> Answers {
        Answers(Mutex::new(None))
    }

    pub(super) fn ask(
        &self,
        wanted: &HashSet<&str>,
        fields: &[&str],
        fetch: impl FnOnce(&[&str]) -> Result<Vec<(String, Value)>, String>,
    ) -> Result<HashMap<String, Value>, String> {
        let mut held = self.0.locked();
        let kept = held.get_or_insert_default();
        kept.retain(|_, (at, _)| at.elapsed() < FRESH);
        let missing: Vec<&str> = wanted.iter().filter(|one| !kept.contains_key(**one)).copied().collect();
        if !missing.is_empty() {
            let found = fetch(&missing)?;
            let now = Instant::now();
            for one in missing {
                kept.insert(one.to_string(), (now, Value::Null));
            }
            for (key, value) in found {
                let slim = fields.iter().filter_map(|field| Some(((*field).to_string(), value.get(field)?.clone()))).collect();
                kept.insert(key, (now, Value::Object(slim)));
            }
        }
        let row = |one: &&str| Some(((*one).to_string(), kept.get(*one).map(|found| &found.1).filter(|found| !found.is_null())?.clone()));
        Ok(wanted.iter().filter_map(row).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_only_once_and_forgets_failures() {
        let answers = Answers::new();
        let wanted = HashSet::from(["a", "b"]);
        assert!(answers.ask(&wanted, &["title"], |_| Err("offline".into())).is_err());
        let first = answers.ask(&wanted, &["title"], |missing| {
            assert_eq!(missing.len(), 2);
            Ok(vec![("a".into(), serde_json::json!({ "title": "A", "body": "long" }))])
        });
        assert_eq!(first.unwrap(), HashMap::from([("a".to_string(), serde_json::json!({ "title": "A" }))]));
        let again = answers.ask(&wanted, &["title"], |_| panic!("asked again"));
        assert_eq!(again.unwrap().len(), 1);
        let more = answers.ask(&HashSet::from(["a", "c"]), &["title"], |missing| {
            assert_eq!(missing, ["c"]);
            Ok(Vec::new())
        });
        assert_eq!(more.unwrap().len(), 1);
    }
}
