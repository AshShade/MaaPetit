//! One account's backpack: what every scan counted and what the client edits by hand.
//!
//! Stored in `config/backpack/CN/<uid>.json`, or `config/backpack/default.json` before any
//! game account is known, with one section per kind of item. An item belongs to one section
//! only, whichever scan saw it, so it has one count. The agent (`shared/backpack_record.py`) reads
//! and writes the same file; writers hold the cooking record's lock.
//!
//! A section also notes what gifts took out of it since it was counted (`Gifts`).
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::account_files::account_path;
use maapetit_storage::{read_json, write_atomic};

const SCHEMA_VERSION: u64 = 1;
/// Cooking ingredients, with a count per star level. Read and written through `cuisine`.
pub(crate) const INGREDIENTS: &str = "ingredients";
/// The most that is recorded of one thing, or of one star level of it.
pub(crate) const MAX_COUNT: u64 = 999_999;

pub(crate) fn backpack_dir(root: &Path) -> PathBuf {
    root.join("config/backpack")
}

pub(crate) fn backpack_path(root: &Path, key: &str) -> PathBuf {
    account_path(&backpack_dir(root), key)
}

/// To change one, read it under the store lock, `set` the sections that change, and save them.
pub(crate) struct Backpack {
    /// A section that is missing was never recorded.
    pub sections: Map<String, Value>,
    pub updated_at: Option<String>,
    changed: BTreeSet<String>,
}

/// Read a backpack, refusing (rather than silently replacing) a file in an unknown format.
pub(crate) fn read_backpack(root: &Path, key: &str) -> Result<Backpack, String> {
    let Some(value) = read_json(&backpack_path(root, key))? else {
        return Ok(Backpack {
            sections: Map::new(),
            updated_at: None,
            changed: BTreeSet::new(),
        });
    };
    let sections = value
        .get("sections")
        .and_then(Value::as_object)
        .filter(|_| value.get("schema_version").and_then(Value::as_u64) == Some(SCHEMA_VERSION))
        .ok_or("背包记录格式无效。")?;
    Ok(Backpack {
        sections: sections.clone(),
        updated_at: value["updated_at"].as_str().map(str::to_string),
        changed: BTreeSet::new(),
    })
}

impl Backpack {
    /// Replace one section and keep the others as they are.
    pub(crate) fn set(&mut self, name: &str, section: Value) {
        self.sections.insert(name.to_string(), section);
        self.changed.insert(name.to_string());
    }

    /// The sections that were `set` since the backpack was read.
    pub(crate) fn changed(&self) -> &BTreeSet<String> {
        &self.changed
    }

    /// Write everything that was `set`, in one step: after an error the file is as it was.
    fn save(&self, root: &Path, key: &str, stamp: &str) -> Result<(), String> {
        let path = backpack_path(root, key);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|_| "无法创建背包记录目录。")?;
        }
        let bytes = serde_json::to_vec_pretty(&json!({
            "schema_version": SCHEMA_VERSION, "sections": self.sections, "updated_at": stamp,
        }))
        .map_err(|_| "背包记录编码失败。")?;
        write_atomic(&path, bytes).map_err(|_| "无法保存背包记录。".to_string())
    }

    /// `save`, and with it `note`, which writes what else belongs to the same change: when that fails,
    /// the file is put back as it was. When nothing was `set`, the file is left alone.
    pub(crate) fn save_with(
        &self,
        root: &Path,
        key: &str,
        stamp: &str,
        note: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        if self.changed.is_empty() {
            return note();
        }
        let path = backpack_path(root, key);
        let before = path.is_file().then(|| std::fs::read(&path)).transpose();
        let before = before.map_err(|_| "无法保存背包记录。")?;
        self.save(root, key, stamp)?;
        note().inspect_err(|_| {
            let restored = match &before {
                Some(bytes) => write_atomic(&path, bytes),
                None => std::fs::remove_file(&path),
            };
            if let Err(error) = restored {
                log::warn!("背包记录没能改回去：{error}");
            }
        })
    }
}

/// What gifts took out of one section, noted in it next to the counts in two fields that are there only
/// when they say something, the same in every section.
///
/// A count that is read or entered again already is without the gifts before it, so whoever does that
/// drops what is noted of it here (`recount`, and `merge_inventory_levels` in `cooking/record.py`), and a
/// scan that replaces a section leaves the fields out. What is still noted can go back, and nothing else
/// can: no time has to be compared for that.
pub(crate) struct Gifts {
    /// `"given"`, `{"<item id>": {"<neighbor>": Went}}`: the last gift to each neighbor.
    given: BTreeMap<String, BTreeMap<String, Went>>,
    /// `"used"`, `{"<item id>": n}`: of the pieces whose number could not be read, how many went to
    /// anybody. Their number stays unknown, but these are not there any more.
    used: BTreeMap<String, u64>,
}

/// What one gift took of one item.
#[derive(Serialize, Deserialize)]
struct Went {
    /// Out of each of its counts: one, or one per star level.
    counts: Vec<u64>,
    /// Out of the pieces whose number could not be read.
    unread: u64,
}

impl Went {
    fn is_empty(&self) -> bool {
        self.unread == 0 && self.counts.iter().all(|n| *n == 0)
    }
}

impl Gifts {
    /// A field that is missing or broken says nothing: then nothing goes back.
    pub(crate) fn of(section: &Value) -> Self {
        fn field<T: Default + DeserializeOwned>(section: &Value, name: &str) -> T {
            section.get(name).and_then(|field| T::deserialize(field).ok()).unwrap_or_default()
        }
        Self { given: field(section, "given"), used: field(section, "used") }
    }

    pub(crate) fn write(&self, section: &mut Value) {
        let Some(section) = section.as_object_mut() else {
            return;
        };
        section.remove("given");
        section.remove("used");
        if !self.given.is_empty() {
            section.insert("given".into(), json!(self.given));
        }
        if !self.used.is_empty() {
            section.insert("used".into(), json!(self.used));
        }
    }

    /// Take `n` pieces of an item for a gift to `who`: out of its `counts`, the first ones first, and what
    /// these do not have out of the `unread` ones, if there are such. Returns whether any went.
    pub(crate) fn take(&mut self, who: &str, id: &str, counts: &mut [u64], unread: bool, n: u64) -> bool {
        let mut left = n.min(MAX_COUNT);
        let counts = counts.iter_mut().map(|have| {
            let out = left.min(*have);
            *have -= out;
            left -= out;
            out
        });
        let went = Went { counts: counts.collect(), unread: if unread { left } else { 0 } };
        if went.is_empty() {
            return false;
        }
        if went.unread > 0 {
            let used = self.used.entry(id.to_string()).or_default();
            *used = used.saturating_add(went.unread);
        }
        self.given.entry(id.to_string()).or_default().insert(who.to_string(), went);
        true
    }

    /// The last gift to `who` is not undone any more.
    pub(crate) fn settle(&mut self, who: &str) {
        self.end(who);
    }

    /// Undo the last gift to `who`. Returns what goes back to the counts, by item id.
    pub(crate) fn undo(&mut self, who: &str) -> Vec<(String, Vec<u64>)> {
        let gone = self.end(who);
        for (id, went) in &gone {
            if let Some(used) = self.used.get_mut(id) {
                *used = used.saturating_sub(went.unread);
            }
        }
        self.used.retain(|_, n| *n > 0);
        gone.into_iter().map(|(id, went)| (id, went.counts)).collect()
    }

    fn end(&mut self, who: &str) -> Vec<(String, Went)> {
        let mut gone = Vec::new();
        self.given.retain(|id, gifts| {
            gone.extend(gifts.remove(who).map(|went| (id.clone(), went)));
            !gifts.is_empty()
        });
        gone
    }

    /// The counts of an item that `again` tells were read or entered again. With `unread` there are still
    /// pieces of it whose number is not known.
    pub(crate) fn recount(&mut self, id: &str, again: impl Fn(usize) -> bool, unread: bool) {
        if !unread {
            self.used.remove(id);
        }
        let Some(gifts) = self.given.get_mut(id) else {
            return;
        };
        gifts.retain(|_, went| {
            for (level, n) in went.counts.iter_mut().enumerate() {
                if again(level) {
                    *n = 0;
                }
            }
            if !unread {
                went.unread = 0;
            }
            !went.is_empty()
        });
        if gifts.is_empty() {
            self.given.remove(id);
        }
    }
}

/// Replace one section and keep the others as they are. The caller holds the store lock.
pub(crate) fn write_section(
    root: &Path,
    key: &str,
    name: &str,
    section: &Value,
    stamp: &str,
) -> Result<(), String> {
    let mut backpack = read_backpack(root, key)?;
    backpack.set(name, section.clone());
    backpack.save(root, key, stamp)
}
