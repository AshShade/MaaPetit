//! How many of each item a backpack scan (扫描背包) saw or was entered by hand: the counted
//! sections of the backpack.
//!
//! One number per item, by handbook id: `{"items": {"<id>": n | null}, "unknown", "source",
//! "updated_at"}`. Null is an item whose number could not be read, `unknown` how many cells were
//! not recognized. As long as there are such cells, an item counted before and not seen now may
//! be one of them: it keeps its earlier number under `"carried"`, with `"carried_at"` for the
//! oldest of them. Without such cells it is gone.
//!
//! `"edited"` has the time of each number changed since the scan, by hand or by a gift; without a
//! number, the item is not there any more. The next scan of the section replaces them. A section that
//! was never scanned has the source `"manual"`: it says nothing about the items it does not name.
//!
//! `"given"` and `"used"` are what gifts took (`Gifts`). An item whose number could not be read stays
//! null after a gift, and has the piece that went under `"used"`.
//!
//! The ingredients a scan sees are not in these sections: each has one count, with its star levels,
//! in the inventory that the stove scan fills too (`cuisine`).
use std::path::Path;

use serde_json::{json, Map, Value};

use super::account_files::now;
use super::account_rules::select_key;
use super::backpack::{read_backpack, Backpack, Gifts, INGREDIENTS, MAX_COUNT};
use super::cuisine::{
    edit_ingredients, give_ingredients, lock_store, merge_scanned_ingredients, read_ingredients,
    return_ingredients, save_backpack, save_backpack_with, valid_material_id, ScannedIngredients,
};
use maapetit_storage::get_app_data_dir;

/// The sections counted this way, one per tab of the backpack.
const SECTIONS: [&str; 6] = ["consumables", "planting", "creatures", "clothing", "furniture", "others"];
const MAX_ITEMS: usize = 4096;

/// `{"<id>": n | null}`. `None` when an id or a number is invalid.
fn clean_items(value: &Value) -> Option<Map<String, Value>> {
    let items = value.as_object().filter(|items| items.len() <= MAX_ITEMS)?;
    items
        .iter()
        .all(|(id, count)| {
            valid_material_id(id)
                && (count.is_null() || count.as_u64().is_some_and(|n| (1..=MAX_COUNT).contains(&n)))
        })
        .then(|| items.clone())
}

fn clean_unknown(value: &Value) -> Option<u64> {
    value["unknown"].as_u64().filter(|n| *n <= MAX_COUNT)
}

/// A stored section, or `None` when it is broken: it then reads as never scanned, and the next
/// scan replaces it.
fn clean_section(value: &Value) -> Option<Value> {
    let stamp = value["updated_at"].as_str()?;
    let mut section = json!({
        "items": clean_items(&value["items"])?, "unknown": clean_unknown(value)?,
        "source": if value["source"] == "manual" { "manual" } else { "scan" }, "updated_at": stamp,
    });
    if let Some(edited) = value.get("edited") {
        let edited = edited.as_object().filter(|times| times.len() <= MAX_ITEMS)?;
        if !edited.iter().all(|(id, at)| valid_material_id(id) && at.is_string()) {
            return None;
        }
        section["edited"] = json!(edited);
    }
    if let Some(carried) = value.get("carried") {
        section["carried"] = json!(clean_items(carried)?);
        section["carried_at"] = json!(value["carried_at"].as_str()?);
    }
    Gifts::of(value).write(&mut section);
    Some(section)
}

/// The last scan of the section recognized every cell: what it did not see is not there.
pub(crate) fn read_whole(backpack: &Backpack, name: &str) -> bool {
    let section = backpack.sections.get(name).and_then(clean_section);
    section.is_some_and(|section| section["source"] == "scan" && section["unknown"] == 0)
}

/// What the scan before counted and this one did not see, and when the oldest of it was read. At most
/// `MAX_ITEMS`, the newer ones first: with more, the whole section would read as broken.
fn carried(previous: &Value, items: &Map<String, Value>) -> Option<(Map<String, Value>, String)> {
    let mut kept = Map::new();
    let mut oldest: Option<&str> = None;
    for (counts, stamp) in [("items", "updated_at"), ("carried", "carried_at")] {
        let Some((counts, stamp)) = previous[counts].as_object().zip(previous[stamp].as_str())
        else {
            continue;
        };
        for (id, count) in counts {
            if kept.len() < MAX_ITEMS && !items.contains_key(id) && !kept.contains_key(id) {
                kept.insert(id.clone(), count.clone());
                oldest = Some(oldest.map_or(stamp, |at| at.min(stamp)));
            }
        }
    }
    oldest.map(|at| (kept, at.to_string()))
}

fn response(root: &Path, selected: &str, active: Option<&str>) -> Result<Value, String> {
    let stored = read_backpack(root, selected)?.sections;
    let sections: Map<String, Value> = SECTIONS
        .iter()
        .filter_map(|name| Some((name.to_string(), clean_section(stored.get(*name)?)?)))
        .collect();
    // A broken inventory is reported where it is used, in the cooking workbench. The items counted
    // here do not depend on it.
    let ingredients = read_ingredients(root, selected).unwrap_or(Value::Null);
    Ok(json!({
        "selected_key": selected, "active_key": active,
        "sections": sections, "ingredients": ingredients,
        "before_account": selected != "default" && has_records(root, "default"),
    }))
}

fn has_records(root: &Path, key: &str) -> bool {
    read_backpack(root, key).is_ok_and(|backpack| backpack.sections.values().any(Value::is_object))
}

fn get_backpack_in(root: &Path, account_key: Option<&str>) -> Result<Value, String> {
    let (selected, active) = select_key(root, account_key)?;
    response(root, &selected, active.as_deref())
}

/// `select_key` for a write: the account has to be named.
fn named_account(root: &Path, account_key: &str) -> Result<(String, Option<String>), String> {
    let (selected, active) = select_key(root, Some(account_key))?;
    if selected != account_key {
        return Err("没有写明要存到哪个账号的背包。".into());
    }
    Ok((selected, active))
}

/// Replace the scanned sections, `{"<section>": {"items": {"<id>": n | null}, "unknown": n}}`, and
/// keep the others. `ingredients` is what the same scan found of them (`ScannedIngredients`). All of
/// it is saved or none.
/// `account_key` is the account the scan read, never a fallback: the one open in the client may have
/// changed since.
fn save_backpack_scan_in(
    root: &Path,
    account_key: &str,
    scanned: &Map<String, Value>,
    ingredients: Option<&Value>,
) -> Result<Value, String> {
    let ingredients = ingredients
        .map(|found| ScannedIngredients::from_value(found).ok_or("背包扫描结果格式无效。"))
        .transpose()?;
    let mut clean = Vec::with_capacity(scanned.len());
    for (name, scan) in scanned {
        let section = SECTIONS.contains(&name.as_str()).then_some(name.as_str());
        let scan = clean_items(&scan["items"]).zip(clean_unknown(scan));
        clean.push(section.zip(scan).ok_or("背包扫描结果格式无效。")?);
    }
    let (selected, active) = named_account(root, account_key)?;
    let _lock = lock_store(root)?;
    let mut backpack = read_backpack(root, &selected)?;
    let stamp = now();
    for (name, (items, unknown)) in clean {
        let previous = backpack.sections.get(name).and_then(clean_section);
        let kept = previous
            .filter(|_| unknown > 0)
            .and_then(|previous| carried(&previous, &items));
        let mut section = json!({ "items": items, "unknown": unknown, "source": "scan", "updated_at": stamp });
        if let Some((kept, at)) = kept {
            section["carried"] = json!(kept);
            section["carried_at"] = json!(at);
        }
        backpack.set(name, section);
    }
    if let Some(ingredients) = ingredients {
        merge_scanned_ingredients(root, &selected, &mut backpack, &ingredients, &stamp)?;
    }
    save_backpack(root, &selected, &backpack, &stamp)?;
    response(root, &selected, active.as_deref())
}

/// Set the number of one item, where 0 takes it out.
fn set_count(section: &mut Value, id: &str, count: u64, stamp: &str) {
    if count > 0 {
        section["items"][id] = json!(count);
    } else if let Some(items) = section["items"].as_object_mut() {
        items.remove(id);
    }
    section["edited"][id] = json!(stamp);
}

/// A section that is to be saved, refused when it could not be read again.
fn checked_section(section: &Value) -> Result<Value, String> {
    clean_section(section).ok_or_else(|| "背包里的物品过多。".into())
}

/// A section with the numbers of single items entered by hand, `{"<id>": n | null}`, where null
/// and 0 take the item out. The others stay as they are.
fn edit_section(previous: Option<Value>, changes: &Value, stamp: &str) -> Result<Value, String> {
    let mut section = previous.unwrap_or_else(
        || json!({ "items": {}, "unknown": 0, "source": "manual", "updated_at": stamp }),
    );
    if section["edited"].is_null() {
        section["edited"] = json!({});
    }
    let mut gifts = Gifts::of(&section);
    for (id, count) in changes.as_object().ok_or("背包修改格式无效。")? {
        let count = count.as_u64().or(count.is_null().then_some(0));
        let count = count.filter(|n| *n <= MAX_COUNT && valid_material_id(id));
        let count = count.ok_or("背包修改格式无效。")?;
        set_count(&mut section, id, count, stamp);
        gifts.recount(id, |_| true, false);
        // Entered by hand, it replaces what a scan carried over.
        if let Some(carried) = section["carried"].as_object_mut() {
            carried.remove(id);
        }
    }
    gifts.write(&mut section);
    if section["carried"].as_object().is_none_or(Map::is_empty) {
        if let Some(fields) = section.as_object_mut() {
            fields.remove("carried");
            fields.remove("carried_at");
        }
    }
    checked_section(&section)
}

/// Change the numbers of single items by hand: `{"<section>": {"<id>": n | null}}`, and under
/// `"ingredients"` the numbers per star level, as in the cooking inventory. All of them are saved or
/// none. `account_key` is the account whose numbers were on the page.
fn edit_backpack_in(
    root: &Path,
    account_key: &str,
    changes: &Map<String, Value>,
) -> Result<Value, String> {
    let (selected, active) = named_account(root, account_key)?;
    let _lock = lock_store(root)?;
    let mut backpack = read_backpack(root, &selected)?;
    let stamp = now();
    for (name, items) in changes.iter().filter(|(name, _)| *name != INGREDIENTS) {
        if !SECTIONS.contains(&name.as_str()) {
            return Err("背包修改格式无效。".into());
        }
        let previous = backpack.sections.get(name).and_then(clean_section);
        backpack.set(name, edit_section(previous, items, &stamp)?);
    }
    if let Some(items) = changes.get(INGREDIENTS) {
        edit_ingredients(root, &selected, &mut backpack, items, &stamp)?;
    }
    save_backpack(root, &selected, &backpack, &stamp)?;
    response(root, &selected, active.as_deref())
}

/// Change every counted section by what a gift takes or brings back.
fn exchange(
    backpack: &mut Backpack,
    mut change: impl FnMut(&mut Value, &mut Gifts),
) -> Result<(), String> {
    for name in SECTIONS {
        let Some(before) = backpack.sections.get(name).and_then(clean_section) else {
            continue;
        };
        let (mut section, mut gifts) = (before.clone(), Gifts::of(&before));
        change(&mut section, &mut gifts);
        gifts.write(&mut section);
        if section != before {
            backpack.set(name, checked_section(&section)?);
        }
    }
    Ok(())
}

/// What is taken out of one account's backpack for something that another record notes, as for a gift,
/// and what comes back when that is undone. All of it is worked out in memory, and `finish` saves it
/// together with that record. The backpack is not read before something is taken or put back, so one that
/// cannot be is in the way of nothing else. The caller holds the store lock.
///
/// What went is noted in the backpack (`Gifts`), under the neighbor it went to. The other record only has to
/// know whether anything did.
pub(crate) struct Exchange<'a> {
    root: &'a Path,
    key: &'a str,
    stamp: &'a str,
    backpack: Option<Backpack>,
}

impl<'a> Exchange<'a> {
    pub(crate) fn with(root: &'a Path, key: &'a str, stamp: &'a str) -> Self {
        Self { root, key, stamp, backpack: None }
    }

    fn backpack(&mut self) -> Result<&mut Backpack, String> {
        match &mut self.backpack {
            Some(backpack) => Ok(backpack),
            closed => Ok(closed.insert(read_backpack(self.root, self.key)?)),
        }
    }

    /// Take these out for a gift to `who`, `{"<id>": n}`, as far as there are any: never more than was counted,
    /// and what was not counted only of an item that was seen without its number. What two tabs show is one
    /// stock and goes out of both. Returns whether anything went. The gift before this one stays given.
    pub(crate) fn take(&mut self, who: &str, wanted: &Map<String, Value>) -> Result<bool, String> {
        let (root, key, stamp) = (self.root, self.key, self.stamp);
        let backpack = self.backpack()?;
        let mut taken = false;
        exchange(backpack, |section, gifts| {
            gifts.settle(who);
            for (id, n) in wanted {
                let Some((held, n)) = section["items"].get(id).cloned().zip(n.as_u64()) else {
                    continue;
                };
                let mut counts: Vec<u64> = held.as_u64().into_iter().collect();
                if gifts.take(who, id, &mut counts, held.is_null(), n) {
                    taken = true;
                    for count in counts {
                        set_count(section, id, count, stamp);
                    }
                }
            }
        })?;
        Ok(give_ingredients(root, key, backpack, who, wanted)? || taken)
    }

    /// Put back what the last gift to `who` took, but for what was counted again since.
    pub(crate) fn put_back(&mut self, who: &str) -> Result<(), String> {
        let stamp = self.stamp;
        let backpack = self.backpack()?;
        exchange(backpack, |section, gifts| {
            for (id, counts) in gifts.undo(who) {
                for n in counts.into_iter().filter(|n| *n > 0) {
                    let have = section["items"][&id].as_u64().unwrap_or(0);
                    set_count(section, &id, (have + n).min(MAX_COUNT), stamp);
                }
            }
        })?;
        return_ingredients(backpack, who)
    }

    /// Save the backpack and what `note` writes, both or neither. Returns whether the backpack changed.
    pub(crate) fn finish(
        self,
        note: impl FnOnce() -> Result<(), String>,
    ) -> Result<bool, String> {
        let Some(backpack) = self.backpack else {
            return note().map(|()| false);
        };
        save_backpack_with(self.root, self.key, &backpack, self.stamp, note)?;
        Ok(!backpack.changed().is_empty())
    }
}

/// The counted sections of one account's backpack and its ingredients (the current account without
/// a key).
pub async fn get_backpack(account_key: Option<String>) -> Result<Value, String> {
    let root = get_app_data_dir()?;
    tokio::task::spawn_blocking(move || get_backpack_in(&root, account_key.as_deref()))
        .await
        .map_err(|error| error.to_string())?
}

/// Save what a backpack scan counted, then call `notify` so other clients reload.
pub async fn save_backpack_scan(
    notify: impl FnOnce(),
    account_key: String,
    sections: Map<String, Value>,
    ingredients: Option<Value>,
) -> Result<Value, String> {
    let root = get_app_data_dir()?;
    let result = tokio::task::spawn_blocking(move || {
        save_backpack_scan_in(&root, &account_key, &sections, ingredients.as_ref())
    })
    .await
    .map_err(|error| error.to_string())??;
    notify();
    Ok(result)
}

/// Save numbers entered by hand, then call `notify` so other clients reload.
pub async fn edit_backpack(
    notify: impl FnOnce(),
    account_key: String,
    changes: Map<String, Value>,
) -> Result<Value, String> {
    let root = get_app_data_dir()?;
    let result = tokio::task::spawn_blocking(move || {
        edit_backpack_in(&root, &account_key, &changes)
    })
    .await
    .map_err(|error| error.to_string())??;
    notify();
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backpack::{backpack_path, write_section};
    use crate::make_temp_root;

    fn save(root: &Path, scanned: Value) -> Result<Value, String> {
        save_backpack_scan_in(root, "CN:500000001", scanned.as_object().unwrap(), None)
    }

    fn save_ingredients(root: &Path, found: Value) -> Result<Value, String> {
        let creatures = json!({ "creatures": { "items": { "44097": 3 }, "unknown": 0 } });
        let sections = creatures.as_object().unwrap();
        Ok(save_backpack_scan_in(root, "CN:500000001", sections, Some(&found))?["ingredients"].clone())
    }

    /// Set a stored section's time, so that a test can tell two scans apart.
    fn date(root: &Path, name: &str, stamp: &str) {
        let mut section = read_backpack(root, "CN:500000001").unwrap().sections[name].clone();
        section["updated_at"] = json!(stamp);
        write_section(root, "CN:500000001", name, &section, stamp).unwrap();
    }

    #[test]
    fn a_scan_replaces_its_sections_and_keeps_the_rest_of_the_backpack() {
        let root = make_temp_root("backpack-scan");
        let ingredients = json!({ "items": { "1001": [1, 2, 3] }, "source": "scan" });
        write_section(&root, "CN:500000001", INGREDIENTS, &ingredients, "2026-01-01T00:00:00Z").unwrap();
        save(&root, json!({ "clothing": { "items": { "7": 1 }, "unknown": 0 } })).unwrap();
        let view = save(&root, json!({ "furniture": { "items": { "1": 26, "2": null }, "unknown": 0 } })).unwrap();
        assert_eq!(view["selected_key"], "CN:500000001");
        assert_eq!(view["sections"]["furniture"]["items"], json!({ "1": 26, "2": null }));
        assert_eq!(view["sections"]["clothing"]["items"], json!({ "7": 1 }));
        assert!(view["sections"].get(INGREDIENTS).is_none());
        assert_eq!(view["ingredients"]["items"], json!({ "1001": [1, 2, 3] }));
        let stored = read_backpack(&root, "CN:500000001").unwrap().sections;
        assert_eq!(stored[INGREDIENTS], ingredients);
        assert_eq!(get_backpack_in(&root, Some("CN:500000001")).unwrap(), view);
        // Another account has its own backpack.
        let other = get_backpack_in(&root, Some("CN:500000002")).unwrap();
        assert_eq!((&other["sections"], &other["ingredients"]), (&json!({}), &Value::Null));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_scan_goes_to_the_account_it_read_and_to_no_other() {
        let root = make_temp_root("backpack-account");
        let sign_in = |key: &str| {
            let index = root.join("config/accounts/index.json");
            std::fs::create_dir_all(index.parent().unwrap()).unwrap();
            std::fs::write(index, json!({ "active_game_account": key }).to_string()).unwrap();
        };
        let furniture = |count: u64| json!({ "furniture": { "items": { "1101": count }, "unknown": 0 } });
        let bytes = |key: &str| std::fs::read(backpack_path(&root, key)).unwrap();
        save(&root, furniture(8)).unwrap();
        let other = furniture(2);
        save_backpack_scan_in(&root, "CN:500000002", other.as_object().unwrap(), None).unwrap();
        let second = bytes("CN:500000002");
        // The client went on to the second account while the first one was scanned.
        sign_in("CN:500000002");
        let view = save(&root, furniture(3)).unwrap();
        assert_eq!((&view["selected_key"], &view["active_key"]), (&json!("CN:500000001"), &json!("CN:500000002")));
        assert_eq!(view["sections"]["furniture"]["items"], json!({ "1101": 3 }));
        assert_eq!(bytes("CN:500000002"), second);
        let first = bytes("CN:500000001");
        // Without an account there is nothing to fall back to, signed in or not.
        for active in ["CN:500000002", ""] {
            sign_in(active);
            for key in ["", " ", " CN:500000001", "CN:x", "../x"] {
                assert!(save_backpack_scan_in(&root, key, other.as_object().unwrap(), None).is_err(), "{key:?}");
                let changes = json!({ "furniture": { "1101": 1 } });
                assert!(edit_backpack_in(&root, key, changes.as_object().unwrap()).is_err(), "{key:?}");
            }
        }
        assert_eq!((bytes("CN:500000001"), bytes("CN:500000002")), (first, second));
        assert!(!backpack_path(&root, "default").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_was_not_seen_is_kept_only_while_cells_were_not_recognized() {
        let root = make_temp_root("backpack-carried");
        let scan = |items: Value, unknown: u64| {
            save(&root, json!({ "furniture": { "items": items, "unknown": unknown } })).unwrap()
                ["sections"]["furniture"].clone()
        };
        assert!(scan(json!({ "1": 5, "2": 3, "3": null }), 1).get("carried").is_none());
        date(&root, "furniture", "2026-01-01T00:00:00Z");
        let second = scan(json!({ "1": 4 }), 2);
        assert_eq!(second["items"], json!({ "1": 4 }));
        assert_eq!(second["carried"], json!({ "2": 3, "3": null }));
        assert_eq!(second["carried_at"], "2026-01-01T00:00:00Z");
        // Seen again it is no longer carried; what is missing longer keeps the oldest time.
        date(&root, "furniture", "2026-02-02T00:00:00Z");
        let third = scan(json!({ "2": 1 }), 1);
        assert_eq!(third["carried"], json!({ "1": 4, "3": null }));
        assert_eq!(third["carried_at"], "2026-01-01T00:00:00Z");
        // Every cell was recognized: what is not there is gone.
        let last = scan(json!({ "2": 1 }), 0);
        assert!(last.get("carried").is_none() && last.get("carried_at").is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn no_more_is_carried_than_a_section_may_hold() {
        let items = |from: usize, to: usize| (from..to).map(|id| (id.to_string(), json!(1))).collect::<Map<_, _>>();
        let previous = json!({
            "items": items(1, 3001), "updated_at": "2026-01-02T00:00:00Z",
            "carried": items(3001, 6001), "carried_at": "2026-01-01T00:00:00Z",
        });
        let (kept, _) = carried(&previous, &Map::new()).unwrap();
        assert_eq!(kept.len(), MAX_ITEMS);
        assert!(clean_items(&json!(kept)).is_some());
        assert!((1..3001).all(|id| kept.contains_key(&id.to_string())), "the newer ones first");
    }

    #[test]
    fn ingredients_a_scan_is_certain_about_change_and_the_others_stay() {
        let root = make_temp_root("backpack-ingredients");
        let before = json!({
            "items": { "41001": [5, 1, 0], "41002": [9, 0, 0], "41003": [2, 0, 0], "50130": [18] },
            "source": "manual", "updated_at": "2026-01-01T00:00:00Z", "coverage": "partial",
            "unresolved": [
                { "rank": 1, "stars": 1, "count": null, "material": "41001" },
                { "rank": 0, "stars": 0, "count": 7 },
            ],
        });
        write_section(&root, "CN:500000001", INGREDIENTS, &before, "2026-01-01T00:00:00Z").unwrap();
        let unread = json!({ "rank": 2, "stars": 1, "count": null, "material": "41003" });
        let after = save_ingredients(&root, json!({
            "items": { "41001": [6, 2, 1], "41004": [1, 0, 0] }, "gone": ["41002"], "doubtful": [],
            "unresolved": [unread], "full": false,
        })).unwrap();
        // 41002 is gone, 41003 there but not read, and the mushrooms were not looked at.
        assert_eq!(after["items"], json!({ "41001": [6, 2, 1], "41004": [1, 0, 0], "50130": [18] }));
        assert_eq!(after["unresolved"], json!([{ "rank": 0, "stars": 0, "count": 7 }, unread]));
        assert_eq!((&after["source"], &after["coverage"]), (&json!("scan"), &json!("partial")));
        assert_ne!(after["updated_at"], before["updated_at"]);
        // The stove page reads the same inventory.
        let record = crate::cuisine::read_cuisine_record_in(&root, Some("CN:500000001")).unwrap();
        assert_eq!(record["record"]["inventory"], after);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_a_doubtful_tab_did_not_show_is_an_old_count_and_no_longer_a_known_one() {
        let root = make_temp_root("backpack-doubtful");
        let (first, second) = ("2026-01-01T00:00:00Z", "2026-02-02T00:00:00Z");
        let before = json!({
            "items": { "41001": [5, 1, 0], "41002": [9, 0, 0], "50130": [18] }, "source": "scan", "updated_at": second,
        });
        write_section(&root, "CN:500000001", INGREDIENTS, &before, second).unwrap();
        // A creature tab with one cell not recognized: 41001 was seen with one star, 41002 not at all.
        let scan = |items: Value| json!({
            "items": items, "gone": [], "doubtful": ["41001", "41002", "41003"], "unresolved": [], "full": false,
        });
        let after = save_ingredients(&root, scan(json!({ "41001": [7, 0, 0] }))).unwrap();
        assert_eq!(after["items"], json!({ "41001": [7, 0, 0], "50130": [18] }));
        assert_eq!(after["carried"], json!({ "41001": [0, 1, 0], "41002": [9, 0, 0] }));
        assert_eq!((&after["coverage"], &after["carried_at"]), (&json!("partial"), &json!(second)));
        // The older of two times stays, a level that is seen again is known again.
        let mut older = after.clone();
        older["carried_at"] = json!(first);
        write_section(&root, "CN:500000001", INGREDIENTS, &older, second).unwrap();
        let after = save_ingredients(&root, scan(json!({ "41002": [4, 0, 0] }))).unwrap();
        assert_eq!(after["items"], json!({ "41002": [4, 0, 0], "50130": [18] }));
        assert_eq!(after["carried"], json!({ "41001": [7, 1, 0] }));
        assert_eq!(after["carried_at"], first);
        // Only a tab read without a doubt says that something is used up.
        let sure = json!({
            "items": { "41002": [4, 0, 0] }, "gone": ["41001", "41003"], "doubtful": [], "unresolved": [], "full": false,
        });
        let after = save_ingredients(&root, sure).unwrap();
        assert_eq!(after["items"], json!({ "41002": [4, 0, 0], "50130": [18] }));
        assert!(after.get("carried").is_none() && after.get("carried_at").is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_scan_of_every_ingredient_is_the_whole_inventory() {
        let root = make_temp_root("backpack-all-ingredients");
        let found = |full: bool| json!({ "items": { "50130": [4] }, "gone": [], "doubtful": [], "unresolved": [], "full": full });
        // The first one ever, of one tab only, does not say that there is nothing else.
        assert_eq!(save_ingredients(&root, found(false)).unwrap()["coverage"], "partial");
        let before = json!({ "items": { "41002": [9, 0, 0] }, "coverage": "partial", "carried": { "41001": [1, 0, 0] } });
        write_section(&root, "CN:500000001", INGREDIENTS, &before, "2026-01-01T00:00:00Z").unwrap();
        let after = save_ingredients(&root, found(true)).unwrap();
        assert_eq!(after["items"], json!({ "50130": [4] }));
        assert!(["coverage", "carried", "unresolved"].iter().all(|field| after.get(*field).is_none()));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ingredients_still_in_the_old_place_are_moved_and_malformed_ones_refused() {
        let root = make_temp_root("backpack-old-ingredients");
        let path = root.join("config/cuisine/CN/500000001.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let old = json!({
            "schema_version": 1, "cooking_level": 7, "recipes": {},
            "inventory": { "items": { "41001": [5, 1, 0], "50130": [18] }, "source": "scan" },
        });
        std::fs::write(&path, serde_json::to_vec(&old).unwrap()).unwrap();
        for bad in [
            json!({ "items": { "41001": 3 }, "gone": [], "doubtful": [], "unresolved": [], "full": false }),
            json!({ "items": {}, "gone": ["x"], "doubtful": [], "unresolved": [], "full": false }),
            json!({ "items": {}, "gone": [], "doubtful": [], "unresolved": [{ "rank": 1 }], "full": false }),
            json!({ "items": {}, "gone": [], "doubtful": [], "unresolved": [] }),
            json!({ "items": {}, "gone": [], "unresolved": [], "full": false }),
            json!({ "items": {}, "gone": [], "doubtful": ["x"], "unresolved": [], "full": false }),
        ] {
            assert!(save_ingredients(&root, bad).is_err());
        }
        assert!(!backpack_path(&root, "CN:500000001").exists());
        let nothing = json!({ "items": {}, "gone": [], "doubtful": [], "unresolved": [], "full": false });
        assert_eq!(save_ingredients(&root, nothing).unwrap()["items"], old["inventory"]["items"]);
        let found = json!({ "items": { "41001": [7, 0, 0] }, "gone": [], "doubtful": [], "unresolved": [], "full": false });
        let after = save_ingredients(&root, found).unwrap();
        assert_eq!(after["items"], json!({ "41001": [7, 0, 0], "50130": [18] }));
        let own: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(own.get("inventory").is_none() && own["cooking_level"] == 7);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_scan_is_saved_whole_or_not_at_all() {
        let root = make_temp_root("backpack-whole");
        let own = root.join("config/cuisine/CN/500000001.json");
        let backpack = backpack_path(&root, "CN:500000001");
        std::fs::create_dir_all(own.parent().unwrap()).unwrap();
        save(&root, json!({ "furniture": { "items": { "1101": 8 }, "unknown": 0 } })).unwrap();
        let tabs = json!({
            "clothing": { "items": { "7": 1 }, "unknown": 0 }, "furniture": { "items": { "1101": 3 }, "unknown": 0 },
        });
        let found = json!({
            "items": { "41001": [1, 0, 0] }, "gone": [], "doubtful": [], "full": false,
            "unresolved": [{ "rank": 2, "stars": 1, "count": null, "material": "41003" }],
        });
        let scan = || save_backpack_scan_in(&root, "CN:500000001", tabs.as_object().unwrap(), Some(&found));
        let refused = |why: &str| {
            let files = || [&own, &backpack].map(|path| std::fs::read(path).ok());
            let before = files();
            assert_eq!(scan().unwrap_err(), why);
            assert!(files() == before, "{why}");
        };
        let ingredients = |section: Value| {
            write_section(&root, "CN:500000001", INGREDIENTS, &section, "2026-01-01T00:00:00Z").unwrap();
        };
        // A cooking record that does not read: the ingredients may still be in there.
        std::fs::write(&own, r#"{"schema_version": 2}"#).unwrap();
        refused("料理记录格式无效。");
        std::fs::remove_file(&own).unwrap();
        ingredients(json!({ "items": 3 }));
        refused("背包记录格式无效。");
        // With what is recorded already it would be more than can be read again.
        ingredients(json!({ "items": {}, "unresolved": vec![json!({ "rank": 0, "stars": 0, "count": null }); 4096] }));
        refused("库存格式无效。");
        ingredients(json!({ "items": {} }));
        #[cfg(windows)]
        {
            let _held = crate::hold(&backpack);
            refused("无法保存背包记录。");
        }
        let view = scan().unwrap();
        assert_eq!(view["sections"]["furniture"]["items"], json!({ "1101": 3 }));
        assert_eq!(view["ingredients"]["items"], json!({ "41001": [1, 0, 0] }));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_scan_that_saw_nothing_leaves_no_file() {
        let root = make_temp_root("backpack-no-tabs");
        let nothing = json!({ "items": {}, "gone": [], "doubtful": [], "unresolved": [], "full": false });
        for ingredients in [None, Some(&nothing)] {
            save_backpack_scan_in(&root, "CN:500000001", &Map::new(), ingredients).unwrap();
        }
        assert!(!backpack_path(&root, "CN:500000001").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_scan_counts_as_saved_before_the_old_place_of_the_ingredients_is_cleared() {
        let root = make_temp_root("backpack-old-held");
        let own = root.join("config/cuisine/CN/500000001.json");
        std::fs::create_dir_all(own.parent().unwrap()).unwrap();
        let old = json!({
            "schema_version": 1, "cooking_level": 7, "recipes": {},
            "inventory": { "items": { "41001": [5, 1, 0], "50130": [18] }, "source": "scan" },
        });
        std::fs::write(&own, old.to_string()).unwrap();
        let held = crate::hold(&own);
        let found = json!({ "items": { "41001": [7, 0, 0] }, "gone": [], "doubtful": [], "unresolved": [], "full": false });
        let after = save_ingredients(&root, found).unwrap();
        assert_eq!(after["items"], json!({ "41001": [7, 0, 0], "50130": [18] }));
        assert_eq!(std::fs::read_to_string(&own).unwrap(), old.to_string());
        // Both files have them now, and only the backpack is asked.
        let record = || crate::cuisine::read_cuisine_record_in(&root, Some("CN:500000001")).unwrap()["record"].clone();
        assert_eq!((&record()["inventory"], &record()["cooking_level"]), (&after, &json!(7)));
        drop(held);
        // The next change of them clears it.
        let after = save_ingredients(&root, json!({ "items": {}, "gone": ["50130"], "doubtful": [], "unresolved": [], "full": false })).unwrap();
        assert_eq!(after["items"], json!({ "41001": [7, 0, 0] }));
        let left: Value = serde_json::from_slice(&std::fs::read(&own).unwrap()).unwrap();
        assert!(left.get("inventory").is_none() && left["cooking_level"] == 7);
        assert_eq!(record()["inventory"], after);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_malformed_scan_is_refused_and_a_broken_section_reads_as_never_scanned() {
        let root = make_temp_root("backpack-bad-scan");
        for bad in [
            json!({ "ingredients": { "items": {}, "unknown": 0 } }),
            json!({ "furniture": { "items": { "1": 0 }, "unknown": 0 } }),
            json!({ "furniture": { "items": { "x": 1 }, "unknown": 0 } }),
            json!({ "furniture": { "items": {}, "unknown": -1 } }),
            json!({ "furniture": { "items": {} } }),
            json!({ "clothing": { "items": { "1": 1 }, "unknown": 0 }, "furniture": null }),
        ] {
            assert!(save(&root, bad).is_err());
        }
        assert!(!backpack_path(&root, "CN:500000001").exists());
        write_section(&root, "CN:500000001", "furniture", &json!({ "items": 3 }), "2026-01-01T00:00:00Z").unwrap();
        let view = get_backpack_in(&root, Some("CN:500000001")).unwrap();
        assert_eq!(view["sections"], json!({}));
        let view = save(&root, json!({ "furniture": { "items": { "1": 1 }, "unknown": 9 } })).unwrap();
        assert_eq!(view["sections"]["furniture"]["items"], json!({ "1": 1 }));
        // A broken inventory leaves the counted items readable.
        write_section(&root, "CN:500000001", INGREDIENTS, &json!({ "items": 3 }), "2026-01-01T00:00:00Z").unwrap();
        let view = get_backpack_in(&root, Some("CN:500000001")).unwrap();
        assert_eq!(view["sections"]["furniture"]["items"], json!({ "1": 1 }));
        assert!(view["ingredients"].is_null());
        std::fs::remove_dir_all(root).unwrap();
    }

    fn edit(root: &Path, changes: Value) -> Result<Value, String> {
        edit_backpack_in(root, "CN:500000001", changes.as_object().unwrap())
    }

    #[test]
    fn a_number_entered_by_hand_stays_until_the_next_scan() {
        let root = make_temp_root("backpack-edit");
        let scan =
            |items: Value, unknown: u32| json!({ "planting": { "items": items, "unknown": unknown } });
        save(&root, scan(json!({ "1": 5, "2": null, "4": 6 }), 1)).unwrap();
        save(&root, scan(json!({ "1": 5, "2": null }), 1)).unwrap();
        date(&root, "planting", "2026-01-01T00:00:00Z");
        let changes = json!({
            "planting": { "1": null, "2": 7, "4": 8, "5": 0 },
            "ingredients": { "41001": [1, 0, 2] },
        });
        let view = edit(&root, changes).unwrap();
        let section = &view["sections"]["planting"];
        assert_eq!(section["items"], json!({ "2": 7, "4": 8 }));
        // The scan keeps its time and what it said of the other cells.
        assert_eq!(section["updated_at"], "2026-01-01T00:00:00Z");
        assert_eq!(section["unknown"], 1);
        assert_eq!(section["source"], "scan");
        assert!(section.get("carried").is_none() && section.get("carried_at").is_none());
        let edited: Vec<_> = section["edited"].as_object().unwrap().keys().collect();
        assert_eq!(edited, ["1", "2", "4", "5"]);
        assert_eq!(view["ingredients"]["items"], json!({ "41001": [1, 0, 2] }));
        assert_eq!(get_backpack_in(&root, Some("CN:500000001")).unwrap(), view);
        let view = save(&root, scan(json!({ "1": 3 }), 0)).unwrap();
        assert_eq!(view["sections"]["planting"]["items"], json!({ "1": 3 }));
        assert!(view["sections"]["planting"].get("edited").is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn an_edit_that_could_not_be_read_again_is_refused_and_changes_nothing() {
        let root = make_temp_root("backpack-edit-unreadable");
        edit(&root, json!({ "planting": { "1": 4 }, "ingredients": { "30161": [12] } })).unwrap();
        let refused = |ingredients: Value| {
            let before = std::fs::read(backpack_path(&root, "CN:500000001")).unwrap();
            let changes = json!({ "planting": { "1": 9 }, "ingredients": ingredients });
            assert!(edit(&root, changes).is_err(), "{ingredients}");
            // The cooking workbench edits the same numbers.
            let patch = json!({ "inventory_items": ingredients });
            let key = Some("CN:500000001");
            assert!(crate::cuisine::update_cuisine_record_in(&root, key, &patch).is_err(), "{ingredients}");
            assert!(std::fs::read(backpack_path(&root, "CN:500000001")).unwrap() == before, "{ingredients}");
        };
        // An ingredient has three star levels or none.
        for levels in [
            json!([5, null]), json!([null, 5]), json!([5, 1]), json!([null]), json!([]), json!([1, 2, 3, 4]),
        ] {
            refused(json!({ "41001": levels }));
        }
        // Each stack without stars may be at either level that is left open: too many to be read again.
        let starless = json!({ "rank": 0, "stars": 0, "count": null, "material": "41002" });
        let many = json!({ "items": { "41002": [7, 0, 0] }, "unresolved": vec![starless; 2100] });
        write_section(&root, "CN:500000001", INGREDIENTS, &many, "2026-01-01T00:00:00Z").unwrap();
        refused(json!({ "41002": [null, 2, null] }));
        assert_eq!(edit(&root, json!({ "ingredients": { "41002": [1, 2, 3] } })).unwrap()["ingredients"]["items"], json!({ "41002": [1, 2, 3] }));
        std::fs::remove_dir_all(root).unwrap();
    }

    /// The same cases as in `cuisine`, through the file.
    #[test]
    fn what_an_edit_saved_is_what_the_next_read_gives() {
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../../../tests/fixtures/cooking/inventory_edits.json"
        ))
        .unwrap();
        for case in cases {
            let root = make_temp_root("backpack-edit-read");
            if !case["before"].is_null() {
                write_section(&root, "CN:500000001", INGREDIENTS, &case["before"], "2026-01-01T00:00:00Z").unwrap();
            }
            let saved = edit(&root, json!({ "ingredients": case["changes"] })).unwrap()["ingredients"].clone();
            let mut after = case["after"].clone();
            after["source"] = json!("manual");
            after["updated_at"] = saved["updated_at"].clone();
            assert_eq!(saved, after, "{}", case["name"]);
            assert_eq!(get_backpack_in(&root, Some("CN:500000001")).unwrap()["ingredients"], after, "{}", case["name"]);
            assert_eq!(read_backpack(&root, "CN:500000001").unwrap().sections[INGREDIENTS], after, "{}", case["name"]);
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    /// Two pages show what was there before either was used. `materialStock.test.ts` checks with the
    /// same cases that a page sends only what was entered on it.
    #[test]
    fn numbers_entered_on_two_pages_that_were_not_read_again_both_stay() {
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../../../tests/fixtures/cooking/stale_page_edits.json"
        ))
        .unwrap();
        let key = Some("CN:500000001");
        // The furniture page and the cooking workbench edit the same numbers.
        let enter = |root: &Path, workbench: bool, entered: &Value| {
            if workbench {
                let patch = json!({ "inventory_items": entered });
                return crate::cuisine::update_cuisine_record_in(root, key, &patch).unwrap()["record"]["inventory"].clone();
            }
            edit(root, json!({ "ingredients": entered })).unwrap()["ingredients"].clone()
        };
        for case in cases {
            for (first, second) in [(false, false), (false, true), (true, false), (true, true)] {
                let root = make_temp_root("backpack-stale-pages");
                let mut before = case["sections"].clone();
                before[INGREDIENTS] = case["ingredients"].clone();
                for (name, section) in before.as_object().unwrap().iter().filter(|(_, section)| section.is_object()) {
                    write_section(&root, "CN:500000001", name, section, "2026-01-01T00:00:00Z").unwrap();
                }
                enter(&root, first, &case["entered"][0]);
                let saved = enter(&root, second, &case["entered"][1]);
                let mut after = case["after"].clone();
                after["source"] = json!("manual");
                after["updated_at"] = saved["updated_at"].clone();
                assert_eq!(saved, after, "{} (workbench: {first}, {second})", case["name"]);
                assert_eq!(get_backpack_in(&root, key).unwrap()["ingredients"], after, "{}", case["name"]);
                std::fs::remove_dir_all(root).unwrap();
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn an_edit_of_a_tab_and_of_ingredients_is_saved_as_one() {
        let root = make_temp_root("backpack-edit-one");
        let own = root.join("config/cuisine/CN/500000001.json");
        std::fs::create_dir_all(own.parent().unwrap()).unwrap();
        let old = json!({ "schema_version": 1, "recipes": {}, "inventory": { "items": { "50130": [18] }, "source": "scan" } });
        std::fs::write(&own, old.to_string()).unwrap();
        // The old place of the ingredients cannot be cleared: that waits, and nothing else does.
        let _held = crate::hold(&own);
        let view = edit(&root, json!({ "planting": { "1": 4 }, "ingredients": { "41001": [1, 0, 2] } })).unwrap();
        assert_eq!(view["sections"]["planting"]["items"], json!({ "1": 4 }));
        assert_eq!(view["ingredients"]["items"], json!({ "41001": [1, 0, 2], "50130": [18] }));
        let _too = crate::hold(&backpack_path(&root, "CN:500000001"));
        let changes = json!({ "planting": { "1": 5 }, "ingredients": { "41001": null } });
        assert_eq!(edit(&root, changes).unwrap_err(), "无法保存背包记录。");
        assert_eq!(get_backpack_in(&root, Some("CN:500000001")).unwrap(), view);
        drop((_held, _too));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_was_recorded_before_an_account_was_known_is_mentioned_and_left_alone() {
        let root = make_temp_root("backpack-before-account");
        assert_eq!(get_backpack_in(&root, Some("CN:500000001")).unwrap()["before_account"], false);
        let entered = json!({ "planting": { "1": 4 } });
        let view = edit_backpack_in(&root, "default", entered.as_object().unwrap()).unwrap();
        assert_eq!(view["before_account"], false);
        let path = backpack_path(&root, "default");
        let kept = std::fs::read(&path).unwrap();
        let view = get_backpack_in(&root, Some("CN:500000001")).unwrap();
        assert_eq!((&view["sections"], &view["before_account"]), (&json!({}), &json!(true)));
        let view = edit(&root, entered).unwrap();
        assert_eq!(view["before_account"], true);
        assert_eq!(std::fs::read(&path).unwrap(), kept);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_section_entered_by_hand_does_not_pass_for_a_scan() {
        let root = make_temp_root("backpack-edit-first");
        for bad in [
            json!({ "elsewhere": { "1": 1 } }),
            json!({ "planting": { "x": 1 } }),
            json!({ "planting": { "1": -1 } }),
            json!({ "planting": { "1": 1_000_000 } }),
            json!({ "planting": [1] }),
            json!({ "planting": { "1": 1 }, "ingredients": { "41001": 3 } }),
        ] {
            assert!(edit(&root, bad).is_err());
        }
        assert!(!backpack_path(&root, "CN:500000001").exists());
        let view = edit(&root, json!({ "planting": { "1": 4 } })).unwrap();
        assert_eq!(view["sections"]["planting"]["source"], "manual");
        assert_eq!(view["sections"]["planting"]["items"], json!({ "1": 4 }));
        let scan = json!({ "planting": { "items": { "2": 1 }, "unknown": 1 } });
        let view = save(&root, scan).unwrap();
        assert_eq!(view["sections"]["planting"]["source"], "scan");
        assert_eq!(view["sections"]["planting"]["carried"], json!({ "1": 4 }));
        // Nor do ingredients entered here, or the star levels of one that were left open.
        let view = edit(&root, json!({ "ingredients": { "41001": [5, null, null] } })).unwrap();
        assert_eq!(view["ingredients"]["items"], json!({ "41001": [5, 0, 0] }));
        assert_eq!(view["ingredients"]["unread_levels"], json!({ "41001": [2, 3] }));
        assert_eq!(view["ingredients"]["coverage"], "partial");
        std::fs::remove_dir_all(root).unwrap();
    }

    /// One change by gifts, at that time.
    fn exchange(root: &Path, at: &str, change: impl FnOnce(&mut Exchange)) -> bool {
        let mut exchange = Exchange::with(root, "CN:500000001", at);
        change(&mut exchange);
        exchange.finish(|| Ok(())).unwrap()
    }

    #[test]
    fn a_backpack_is_as_it_was_when_what_happened_to_it_is_not_noted() {
        let root = make_temp_root("backpack-not-noted");
        let path = backpack_path(&root, "CN:500000001");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let stored = || std::fs::read_to_string(&path).unwrap();
        let items = || read_backpack(&root, "CN:500000001").unwrap().sections["planting"]["items"].clone();
        let not_noted = |mut exchange: Exchange, change: &dyn Fn(&mut Exchange), during: Value| {
            let before = stored();
            change(&mut exchange);
            assert_eq!(stored(), before, "nothing is saved until it is noted");
            let noted = exchange.finish(|| {
                assert_eq!(items(), during);
                Err("disk full".into())
            });
            assert_eq!((noted, stored()), (Err("disk full".into()), before));
        };
        // As the agent writes it, which is not how it is written here.
        let text = r#"{"schema_version": 1, "sections": {"planting": {"items": {"1": 3}, "unknown": 0, "updated_at": "2026-01-01T00:00:00Z"}}, "updated_at": null}"#;
        std::fs::write(&path, text).unwrap();
        let (gift, undone) = ("2026-02-02T00:00:00Z", "2026-03-03T00:00:00Z");
        let at = |stamp| Exchange::with(&root, "CN:500000001", stamp);
        let wanted = Map::from_iter([("1".to_string(), json!(2))]);
        let take = |exchange: &mut Exchange| assert!(exchange.take("yunguo", &wanted).unwrap());
        let put_back = |exchange: &mut Exchange| exchange.put_back("yunguo").unwrap();
        not_noted(at(gift), &take, json!({ "1": 1 }));
        assert!(exchange(&root, gift, take));
        not_noted(at(undone), &put_back, json!({ "1": 3 }));
        assert!(exchange(&root, undone, put_back));
        assert_eq!(items(), json!({ "1": 3 }));
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Note a gift to that neighbor, or undo the last one with null. Returns whether the backpack changed.
    fn give(root: &Path, who: &str, gift: Value) -> bool {
        let changes = json!({ "sent": { who: gift } });
        crate::neighbors::update_in(root, "CN:500000001", changes.as_object().unwrap()).unwrap().1
    }

    fn gift(day: &str, uses: Value) -> Value {
        json!({ "day": day, "gift": null, "uses": uses })
    }

    const TODAY: &str = "2026-12-24";

    /// Both have two things: the first is given away, the second has nothing to do with that.
    fn scan_both(root: &Path, planted: Value, fish: u64) {
        let planting = json!({ "planting": { "items": { "1": planted, "2": 2 }, "unknown": 0 } });
        let found = json!({ "items": { "41001": [fish, 0, 3], "50130": [4] }, "gone": [], "doubtful": [], "unresolved": [], "full": false });
        save_backpack_scan_in(root, "CN:500000001", planting.as_object().unwrap(), Some(&found)).unwrap();
    }

    fn stored(root: &Path, name: &str) -> Value {
        read_backpack(root, "CN:500000001").unwrap().sections[name].clone()
    }

    /// How many there are of the first one, on the tab and with one star.
    fn first(root: &Path) -> (Value, Value) {
        (stored(root, "planting")["items"]["1"].clone(), stored(root, INGREDIENTS)["items"]["41001"][0].clone())
    }

    /// All of this takes less than a second, which is as exact as the times in the file are.
    #[test]
    fn a_gift_comes_back_unless_the_thing_itself_was_counted_again() {
        let later = |root: &Path| ["planting", INGREDIENTS].iter().for_each(|name| date(root, name, "2999-01-01T00:00:00Z"));
        type Happened<'a> = &'a dyn Fn(&Path);
        let since: [(&str, Happened, (u64, u64)); 7] = [
            ("nothing happened", &|_| (), (5, 6)),
            ("another thing entered", &|root| { edit(root, json!({ "planting": { "2": 7 }, "ingredients": { "50130": [8] } })).unwrap(); later(root) }, (5, 6)),
            ("scanned", &|root| scan_both(root, json!(4), 5), (4, 5)),
            ("scanned later", &|root| { scan_both(root, json!(4), 5); later(root) }, (4, 5)),
            ("entered by hand", &|root| drop(edit(root, json!({ "planting": { "1": 7 }, "ingredients": { "41001": [8, null, null] } }))), (7, 8)),
            ("another star level entered", &|root| { edit(root, json!({ "ingredients": { "41001": [null, 8, null] } })).unwrap(); later(root) }, (5, 6)),
            ("another tab scanned", &|root| drop(save(root, json!({ "furniture": { "items": { "1101": 3 }, "unknown": 0 } }))), (5, 6)),
        ];
        for (what, happened, (planted, fish)) in since {
            let root = make_temp_root("backpack-since");
            scan_both(&root, json!(5), 6);
            assert!(give(&root, "yunguo", gift(TODAY, json!({ "1": 1, "41001": 1 }))), "{what}");
            assert_eq!(first(&root), (json!(4), json!(5)), "{what}");
            happened(&root);
            give(&root, "yunguo", Value::Null);
            assert_eq!(first(&root), (json!(planted), json!(fish)), "{what}");
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn undoing_a_gift_brings_back_what_that_one_took() {
        let root = make_temp_root("backpack-two-gifts");
        let both = json!({ "1": 1, "41001": 1 });
        scan_both(&root, json!(5), 6);
        give(&root, "isaki", gift(TODAY, both.clone()));
        scan_both(&root, json!(5), 6);
        give(&root, "yunguo", gift(TODAY, both.clone()));
        // The later gift was taken from the same things, which says nothing about the earlier one.
        assert!(!give(&root, "isaki", Value::Null));
        assert_eq!(first(&root), (json!(4), json!(5)));
        assert!(give(&root, "yunguo", Value::Null));
        assert_eq!(first(&root), (json!(5), json!(6)));
        // What the same neighbor got the day before stays given, whether the next gift is the same thing or not.
        give(&root, "yunguo", gift("2026-12-23", both));
        give(&root, "yunguo", gift(TODAY, json!({ "41001": 1 })));
        assert_eq!(first(&root), (json!(4), json!(4)));
        give(&root, "yunguo", Value::Null);
        assert_eq!(first(&root), (json!(4), json!(5)));
        assert!(["planting", INGREDIENTS].iter().all(|name| stored(&root, name).get("given").is_none()));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_was_given_of_an_unknown_number_is_remembered_until_it_is_counted() {
        let root = make_temp_root("backpack-given-unknown");
        let stack = |id: &str, stars: u64| json!({ "rank": 1, "stars": stars, "count": null, "material": id });
        let scan = || {
            let creatures = json!({ "creatures": { "items": { "1": null }, "unknown": 0 } });
            let found = json!({ "items": { "50130": [1] }, "gone": [], "doubtful": [], "unresolved": [stack("50130", 0), stack("41001", 2)], "full": true });
            save_backpack_scan_in(&root, "CN:500000001", creatures.as_object().unwrap(), Some(&found)).unwrap();
        };
        let used = || (stored(&root, "creatures")["used"].clone(), stored(&root, INGREDIENTS)["used"].clone());
        scan();
        let (tab, inventory) = (stored(&root, "creatures"), stored(&root, INGREDIENTS));
        assert!(give(&root, "isaki", gift(TODAY, json!({ "1": 1, "50130": 1 }))));
        // One of the mushrooms was counted, and that one went first.
        assert_eq!(used(), (json!({ "1": 1 }), Value::Null));
        give(&root, "yunguo", gift(TODAY, json!({ "1": 1, "50130": 1, "41001": 1 })));
        assert_eq!(used(), (json!({ "1": 2 }), json!({ "50130": 1, "41001": 1 })));
        // The numbers are as unknown as before.
        assert_eq!(stored(&root, "creatures")["items"], json!({ "1": null }));
        assert_eq!(stored(&root, INGREDIENTS)["unresolved"], inventory["unresolved"]);
        assert_eq!(get_backpack_in(&root, Some("CN:500000001")).unwrap()["sections"]["creatures"]["used"], json!({ "1": 2 }));
        give(&root, "isaki", Value::Null);
        assert_eq!(used(), (json!({ "1": 1 }), json!({ "50130": 1, "41001": 1 })));
        give(&root, "yunguo", Value::Null);
        assert_eq!((stored(&root, "creatures"), stored(&root, INGREDIENTS)), (tab.clone(), inventory.clone()));
        // Given on another day, it stays used up when the next gift is undone.
        give(&root, "yunguo", gift("2026-12-23", json!({ "1": 1 })));
        give(&root, "yunguo", gift(TODAY, json!({ "1": 1, "41001": 1 })));
        give(&root, "yunguo", Value::Null);
        assert_eq!(used(), (json!({ "1": 1 }), Value::Null));
        // Counted again, whatever is there is there.
        give(&root, "yunguo", gift(TODAY, json!({ "1": 1, "41001": 1 })));
        scan();
        assert_eq!(used(), (Value::Null, Value::Null));
        assert!(!give(&root, "yunguo", Value::Null));
        give(&root, "yunguo", gift(TODAY, json!({ "1": 1, "41001": 1 })));
        edit(&root, json!({ "creatures": { "1": 3 }, "ingredients": { "41001": [null, 2, null] } })).unwrap();
        assert_eq!(used(), (Value::Null, Value::Null));
        assert!(!give(&root, "yunguo", Value::Null));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_doubtful_scan_leaves_nothing_a_gift_could_come_back_to() {
        let root = make_temp_root("backpack-given-doubtful");
        scan_both(&root, json!(5), 6);
        give(&root, "yunguo", gift(TODAY, json!({ "41001": 1 })));
        save_ingredients(&root, json!({ "items": {}, "gone": [], "doubtful": ["41001"], "unresolved": [], "full": false })).unwrap();
        // The cooking picker or a hand edit counts one star level of it.
        let entered = edit(&root, json!({ "ingredients": { "41001": [null, 2, null] } })).unwrap()["ingredients"].clone();
        assert_eq!((&entered["items"]["41001"], &entered["unread_levels"]["41001"]), (&json!([0, 2, 0]), &json!([1, 3])));
        assert!(!give(&root, "yunguo", Value::Null));
        assert_eq!(stored(&root, INGREDIENTS), entered);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_file_that_does_not_say_what_gifts_took_keeps_its_counts() {
        let root = make_temp_root("backpack-given-missing");
        let went = |fields: Value| {
            let mut planting = json!({ "items": { "1": 5 }, "unknown": 0, "source": "scan", "updated_at": "2026-01-01T00:00:00Z" });
            planting.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
            write_section(&root, "CN:500000001", "planting", &planting, "2026-01-01T00:00:00Z").unwrap();
        };
        for fields in [json!({}), json!({ "given": { "1": 1 }, "used": 3 }), json!({ "given": { "1": { "yunguo": { "counts": [-1], "unread": 0 } } } })] {
            went(json!({}));
            give(&root, "yunguo", gift(TODAY, json!({ "1": 1 })));
            went(fields.clone());
            assert!(!give(&root, "yunguo", Value::Null), "{fields}");
            let view = get_backpack_in(&root, Some("CN:500000001")).unwrap();
            assert_eq!(view["sections"]["planting"]["items"], json!({ "1": 5 }), "{fields}");
            assert!(view["sections"]["planting"].get("used").is_none(), "{fields}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_backpack_in_an_unknown_format_is_not_overwritten() {
        let root = make_temp_root("backpack-scan-format");
        let path = backpack_path(&root, "CN:500000001");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, br#"{"schema_version": 2, "sections": {}}"#).unwrap();
        let before = std::fs::read(&path).unwrap();
        assert!(get_backpack_in(&root, Some("CN:500000001")).is_err());
        assert!(save(&root, json!({ "furniture": { "items": {}, "unknown": 0 } })).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        std::fs::remove_dir_all(root).unwrap();
    }
}
