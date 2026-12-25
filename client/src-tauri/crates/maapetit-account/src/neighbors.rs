//! What one account knows about its neighbors: which of their gift preferences it has found out.
//!
//! Stored in `config/neighbors` (`account_files`). The desktop and web clients edit it, by hand and
//! with what a scan of the game read.
//!
//! A thing is known by its id in the game (`"30109"`), as in the other records: the game may give it
//! another name, and two things can have the same. A tag has no id and is known by its name, `"#绿色"`.
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::LazyLock;

use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::account_files::{now, NEIGHBORS as FILES};
use super::cuisine::valid_material_id;

const SCHEMA_VERSION: u64 = 1;
const KINDS: [&str; 3] = ["love", "like", "dislike"];
const PARTS: [&str; 1] = ["found"];
const MAX_NEIGHBORS: usize = 128;
const MAX_GIFTS: usize = 64;
const MAX_LEN: usize = 40;
/// Why a scan was not saved, for the page that tells the player: it goes by the name in front.
const MISMATCH: &str = "NEIGHBOR_SCAN_MISMATCH: 没有读到 UID，扫描到的喜好和友邻记录对不上。";

fn valid_id(id: &str) -> bool {
    (1..=MAX_LEN).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// What a neighbor likes or dislikes: the id of a thing, or a tag as the game writes it.
fn valid_gift(key: &str) -> bool {
    match key.strip_prefix('#') {
        Some(tag) => (1..=MAX_LEN).contains(&tag.chars().count()) && !tag.chars().any(char::is_control),
        None => valid_material_id(key),
    }
}

/// `{"love"|"like"|"dislike": {thing or tag: value}}`, every value accepted by `valid`.
fn valid_found(value: &Value, valid: fn(&Value) -> bool) -> bool {
    value.as_object().is_some_and(|kinds| {
        kinds.iter().all(|(kind, gifts)| {
            KINDS.contains(&kind.as_str())
                && gifts.as_object().is_some_and(|gifts| {
                    gifts.len() <= MAX_GIFTS
                        && gifts.iter().all(|(gift, value)| valid_gift(gift) && valid(value))
                })
        })
    })
}

/// Name -> id of the things on the lists of the handbook.
static THINGS: LazyLock<BTreeMap<String, String>> = LazyLock::new(|| {
    #[derive(Deserialize)]
    struct Listed {
        gifts: BTreeMap<String, Vec<Gift>>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Gift {
        name: String,
        item_id: Option<u64>,
    }
    let neighbors: Vec<Listed> = serde_json::from_str(include_str!("../../../../src/data/handbook/neighbors.json"))
        .expect("invalid list of neighbors");
    let gifts = neighbors.into_iter().flat_map(|listed| listed.gifts.into_values().flatten());
    gifts.filter_map(|gift| Some((gift.name, gift.item_id?.to_string()))).collect()
});

/// What development versions wrote before the record was first released, with names for things and tags alike.
fn from_names(kinds: &Value) -> Value {
    let key = |name: &str| match THINGS.get(name) {
        Some(id) => id.clone(),
        None if valid_gift(name) => name.to_string(),
        None => format!("#{name}"),
    };
    let mut kinds = kinds.clone();
    for gifts in kinds.as_object_mut().into_iter().flatten().filter_map(|(_, gifts)| gifts.as_object_mut()) {
        *gifts = std::mem::take(gifts).into_iter().map(|(name, known)| (key(&name), known)).collect();
    }
    kinds
}

/// neighbor id -> kind -> thing or tag -> whether it was found out. A file with a part this version does
/// not know is refused: the next change would drop it.
fn parse(value: &Value) -> Option<Map<String, Value>> {
    if value.get("schema_version")?.as_u64()? != SCHEMA_VERSION {
        return None;
    }
    let mut parts = value.as_object()?.keys().map(String::as_str);
    if !parts.all(|part| PARTS.contains(&part) || ["schema_version", "updated_at"].contains(&part)) {
        return None;
    }
    let found = value.get("found")?.as_object()?.iter().map(|(id, kinds)| (id.clone(), from_names(kinds)));
    let found: Map<_, _> = found.collect();
    found.iter().all(|(id, kinds)| valid_id(id) && valid_found(kinds, Value::is_boolean)).then_some(found)
}

fn response(root: &Path, key: &str, found: Map<String, Value>) -> Value {
    json!({ "account_key": key, "accounts": FILES.accounts(root, key), "found": found })
}

pub(super) fn read_in(root: &Path, account_key: Option<&str>) -> Result<Value, String> {
    let _lock = FILES.lock(root)?;
    let key = FILES.shown_key(root, account_key)?;
    let found = FILES.load(root, &key, parse)?.unwrap_or_default();
    Ok(response(root, &key, found))
}

/// Whether one that `known` has as found out is not, according to `found`.
fn hides_again(found: &Map<String, Value>, known: &Map<String, Value>) -> bool {
    let kinds = found.iter().flat_map(|(id, kinds)| kinds.as_object().into_iter().flatten().map(move |(kind, gifts)| (id, kind, gifts)));
    let mut gifts = kinds.flat_map(|(id, kind, gifts)| gifts.as_object().into_iter().flatten().map(move |(gift, found)| (id, kind, gift, found)));
    gifts.any(|(id, kind, gift, found)| found == false && known.get(id).is_some_and(|known| known[kind][gift] == true))
}

/// Apply `{"found": {neighbor id: {kind: {thing or tag: true | false | null}}}}`: every one is set or
/// forgotten on its own, so what a change does not mention stays as it was.
///
/// With `"account_certain": false` it comes from a scan that the game did not show the account to. The game
/// never hides a preference again: when it has one hidden that the record says was found out, somebody else is
/// signed in, and nothing is changed (`MISMATCH`).
pub(super) fn update_in(
    root: &Path,
    key: &str,
    changes: &Map<String, Value>,
) -> Result<Value, String> {
    let known = |value: &Value| value.is_boolean() || value.is_null();
    let valid = changes.iter().all(|(part, value)| match part.as_str() {
        "found" => value.as_object().is_some_and(|neighbors| {
            neighbors.iter().all(|(id, kinds)| valid_id(id) && valid_found(kinds, known))
        }),
        "account_certain" => value.is_boolean(),
        _ => false,
    });
    if !valid {
        return Err("友邻记录的内容无效。".into());
    }
    let changed = changes.get("found").and_then(Value::as_object);
    let certain = changes.get("account_certain") != Some(&Value::Bool(false));
    let _lock = FILES.lock(root)?;
    let key = FILES.changed_key(root, key)?;
    let mut found = FILES.load(root, &key, parse)?.unwrap_or_default();
    if !certain && changed.is_some_and(|changed| hides_again(changed, &found)) {
        return Err(MISMATCH.into());
    }
    for (id, kinds) in changed.into_iter().flatten() {
        let mut neighbor = found.remove(id).unwrap_or_else(|| json!({}));
        for (kind, gifts) in kinds.as_object().into_iter().flatten() {
            for (gift, value) in gifts.as_object().into_iter().flatten() {
                neighbor[kind.as_str()][gift.as_str()] = value.clone();
            }
            if let Some(gifts) = neighbor[kind.as_str()].as_object_mut() {
                gifts.retain(|_, value| !value.is_null());
            }
        }
        if let Some(kinds) = neighbor.as_object_mut() {
            // With nothing in it, it is as if never recorded: the client counts what was found out as soon
            // as there is an entry.
            kinds.retain(|_, gifts| gifts.as_object().is_some_and(|gifts| !gifts.is_empty()));
            if kinds.is_empty() {
                continue;
            }
        }
        if !valid_found(&neighbor, Value::is_boolean) {
            return Err(format!("一位友邻最多记 {MAX_GIFTS} 条喜好。"));
        }
        found.insert(id.clone(), neighbor);
    }
    if found.len() > MAX_NEIGHBORS {
        return Err(format!("最多记 {MAX_NEIGHBORS} 位友邻。"));
    }
    let file = json!({ "schema_version": SCHEMA_VERSION, "found": found, "updated_at": now() });
    FILES.save(root, &key, &file)?;
    Ok(response(root, &key, found))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::make_temp_root;

    const ACCOUNT: &str = "CN:100000001";
    const OTHER: &str = "CN:100000002";

    fn update(root: &Path, key: &str, changes: Value) -> Result<Value, String> {
        update_in(root, key, json!({ "found": changes }).as_object().unwrap())
    }

    fn read(root: &Path) -> Value {
        read_in(root, None).unwrap()
    }

    #[test]
    fn a_change_leaves_alone_what_it_does_not_mention() {
        let root = make_temp_root("neighbors");
        let nobody = json!([{ "key": "default", "uid": null, "is_active": false }]);
        assert_eq!(read(&root), json!({ "account_key": "default", "accounts": nobody, "found": {} }));
        let scan = json!({ "heyu": { "love": { "2289": true, "2010075": false }, "dislike": { "#荤菜": true } } });
        update(&root, "default", scan).unwrap();
        update(&root, "default", json!({ "heyu": { "love": { "2010075": true, "2289": null } } })).unwrap();
        let found = json!({ "heyu": { "love": { "2010075": true }, "dislike": { "#荤菜": true } } });
        assert_eq!(read(&root)["found"], found);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_file_with_names_from_before_the_first_release_is_read_and_written_with_ids() {
        let root = make_temp_root("neighbors-names");
        let path = FILES.path(&root, ACCOUNT);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        // 辣椒 is a tag here, and a thing as well.
        let file = json!({ "schema_version": 1, "updated_at": "2026-12-23T00:00:00Z", "found": {
            "yunguo": { "love": { "竹子": true, "苹果": false }, "like": { "绿色": true } },
            "manna": { "dislike": { "辣椒": true, "浅黄循环回收箱": false } },
        } });
        std::fs::write(&path, file.to_string()).unwrap();
        let mut found = json!({
            "yunguo": { "love": { "30109": true, "30161": false }, "like": { "#绿色": true } },
            "manna": { "dislike": { "#辣椒": true, "1637": false } },
        });
        assert_eq!(read(&root)["found"], found);
        update(&root, ACCOUNT, json!({ "yunguo": { "love": { "30161": true } } })).unwrap();
        found["yunguo"]["love"]["30161"] = json!(true);
        let stored: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(stored["found"], found);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_neighbor_nothing_is_recorded_of_is_not_in_the_record() {
        let root = make_temp_root("neighbors-nothing");
        // A scan reports every kind, also one it could tell nothing in.
        let scan = json!({
            "heyu": { "love": { "2289": true }, "like": {}, "dislike": {} },
            "tika": { "love": {}, "like": {}, "dislike": {} },
            "harpeno": {},
        });
        let seen = update(&root, ACCOUNT, scan).unwrap();
        assert_eq!(seen["found"], json!({ "heyu": { "love": { "2289": true } } }));
        // The same after the last mark was taken back.
        update(&root, ACCOUNT, json!({ "heyu": { "love": { "2289": null } } })).unwrap();
        assert_eq!(read(&root)["found"], json!({}));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_scan_that_may_be_of_somebody_else_is_held_against_the_record_it_goes_into() {
        let root = make_temp_root("neighbors-uncertain");
        let scan = |certain: bool, found: Value| {
            update_in(&root, ACCOUNT, json!({ "found": found, "account_certain": certain }).as_object().unwrap())
        };
        let hidden = json!({ "heyu": { "love": { "2010075": false, "2289": true } } });
        // It fits a record that knows nothing of that one, or has it as hidden.
        assert_eq!(scan(false, hidden.clone()).unwrap()["found"], hidden);
        assert_eq!(scan(false, hidden.clone()).unwrap()["found"], hidden);
        let known = json!({ "heyu": { "love": { "2010075": true, "2289": true } } });
        update(&root, ACCOUNT, known.clone()).unwrap();
        let more = json!({ "heyu": { "love": { "2010075": false } }, "tika": { "like": { "#白色": true } } });
        assert_eq!(scan(false, more.clone()).unwrap_err(), MISMATCH);
        assert_eq!(read(&root)["found"], known);
        // When the game showed whose it is, the record is wrong.
        let corrected = scan(true, more).unwrap()["found"].clone();
        assert_eq!(corrected, json!({ "heyu": { "love": { "2010075": false, "2289": true } }, "tika": { "like": { "#白色": true } } }));
        assert!(update_in(&root, ACCOUNT, json!({ "account_certain": null }).as_object().unwrap()).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn what_another_page_notes_while_a_scan_waits_to_be_saved_counts() {
        let root = make_temp_root("neighbors-meanwhile");
        let hidden = json!({ "found": { "heyu": { "love": { "2010075": false } } }, "account_certain": false });
        // The other page has the lock already when the scan comes, and has not saved yet.
        let lock = FILES.lock(&root).unwrap();
        std::thread::scope(|threads| {
            let saved = threads.spawn(|| update_in(&root, ACCOUNT, hidden.as_object().unwrap()));
            std::thread::sleep(std::time::Duration::from_millis(100));
            let known = json!({ "heyu": { "love": { "2010075": true } } });
            FILES.save(&root, ACCOUNT, &json!({ "schema_version": SCHEMA_VERSION, "found": known })).unwrap();
            drop(lock);
            assert_eq!(saved.join().unwrap().unwrap_err(), MISMATCH);
            assert_eq!(read(&root)["found"], known);
        });
        let _ = std::fs::remove_dir_all(&root);
    }

    fn sign_in(root: &Path, key: &str) {
        let index = root.join("config/accounts/index.json");
        std::fs::create_dir_all(index.parent().unwrap()).unwrap();
        std::fs::write(index, json!({ "active_game_account": key }).to_string()).unwrap();
    }

    #[test]
    fn the_first_account_a_scan_reads_takes_over_what_was_ticked_before() {
        // Nothing says which account is active until some task of the game has written it down.
        let root = make_temp_root("neighbors-account");
        update(&root, "default", json!({ "tika": { "like": { "#绿色": true } } })).unwrap();
        update(&root, ACCOUNT, json!({ "heyu": { "like": { "#白色": true } } })).unwrap();
        let both = json!({ "heyu": { "like": { "#白色": true } }, "tika": { "like": { "#绿色": true } } });
        let seen = read(&root);
        assert_eq!((&seen["account_key"], &seen["found"]), (&json!(ACCOUNT), &both));
        assert!(!FILES.path(&root, "default").exists());
        // The second account starts with a record of its own.
        sign_in(&root, OTHER);
        assert_eq!(read(&root)["found"], json!({}));
        sign_in(&root, ACCOUNT);
        assert_eq!(read(&root)["found"], both);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn what_was_ticked_for_one_of_two_accounts_is_given_to_neither() {
        let root = make_temp_root("neighbors-whose");
        std::fs::create_dir_all(root.join("config/backpack/CN")).unwrap();
        for uid in ["100000001", "100000002"] {
            std::fs::write(root.join(format!("config/backpack/CN/{uid}.json")), "{}").unwrap();
        }
        let ticked = json!({ "tika": { "like": { "#绿色": true } } });
        update(&root, "default", ticked.clone()).unwrap();
        update(&root, ACCOUNT, json!({ "heyu": { "like": { "#白色": true } } })).unwrap();
        sign_in(&root, OTHER);
        let seen = read(&root);
        assert_eq!((&seen["account_key"], &seen["found"]), (&json!(OTHER), &json!({})));
        // It stays a record of its own, and a change made there stays there.
        let seen = update(&root, "default", json!({ "tika": { "like": { "#蓝色": true } } })).unwrap();
        assert_eq!(seen["account_key"], "default");
        assert_eq!(seen["found"], json!({ "tika": { "like": { "#绿色": true, "#蓝色": true } } }));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn of_several_accounts_the_active_one_is_shown() {
        let root = make_temp_root("neighbors-several");
        let other = OTHER;
        update(&root, "default", json!({ "tika": { "like": { "#绿色": true } } })).unwrap();
        std::fs::create_dir_all(root.join("config/backpack/CN")).unwrap();
        std::fs::write(root.join("config/backpack/CN/100000001.json"), "{}").unwrap();
        update(&root, other, json!({ "heyu": { "like": { "#白色": true } } })).unwrap();
        // Whose the record without an account is stays open, so it stays where it is and in sight.
        let seen = read(&root);
        assert_eq!(seen["account_key"], "default");
        assert_eq!(seen["found"]["tika"]["like"]["#绿色"], true);
        // Without it, whoever has a record is shown rather than an account that has none.
        std::fs::remove_file(FILES.path(&root, "default")).unwrap();
        assert_eq!(read(&root)["account_key"], other);
        update(&root, ACCOUNT, json!({})).unwrap();
        assert_eq!(read(&root)["account_key"], ACCOUNT);
        sign_in(&root, other);
        assert_eq!(read(&root)["found"]["heyu"]["like"]["#白色"], true);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_record_of_every_account_can_be_asked_for() {
        let root = make_temp_root("neighbors-asked");
        let listed = |seen: &Value| -> Vec<(String, bool)> {
            let account = |entry: &Value| (entry["key"].as_str().unwrap().into(), entry["is_active"] == true);
            seen["accounts"].as_array().unwrap().iter().map(account).collect()
        };
        // Asking for an account nothing is known of gives it nothing: the usual record is shown.
        update(&root, "default", json!({ "heyu": { "like": { "#白色": true } } })).unwrap();
        assert_eq!(read_in(&root, Some(ACCOUNT)).unwrap()["account_key"], "default");
        assert!(FILES.path(&root, "default").exists() && !FILES.path(&root, ACCOUNT).exists());
        update(&root, ACCOUNT, json!({})).unwrap();
        assert_eq!(listed(&read(&root)), [(ACCOUNT.into(), false)]);
        update(&root, OTHER, json!({ "tika": { "like": { "#绿色": true } } })).unwrap();
        // Nothing says who plays: the first one is shown, and the other one is there as well.
        let seen = read(&root);
        assert_eq!(seen["account_key"], ACCOUNT);
        assert_eq!(listed(&seen), [(ACCOUNT.into(), false), (OTHER.into(), false)]);
        let seen = read_in(&root, Some(OTHER)).unwrap();
        assert_eq!((&seen["account_key"], &seen["found"]), (&json!(OTHER), &json!({ "tika": { "like": { "#绿色": true } } })));
        sign_in(&root, OTHER);
        assert_eq!(read(&root)["account_key"], OTHER);
        let seen = read_in(&root, Some(ACCOUNT)).unwrap();
        assert_eq!((&seen["account_key"], &seen["found"]), (&json!(ACCOUNT), &json!({ "heyu": { "like": { "#白色": true } } })));
        assert_eq!(listed(&seen), [(OTHER.into(), true), (ACCOUNT.into(), false)]);
        assert!(read_in(&root, Some("CN:../x")).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn bad_changes_and_bad_files_are_refused_and_nothing_is_written() {
        let root = make_temp_root("neighbors-bad");
        update(&root, ACCOUNT, json!({ "heyu": { "like": { "#白色": true } } })).unwrap();
        let path = FILES.path(&root, ACCOUNT);
        let before = std::fs::read(&path).unwrap();
        let many: Map<String, Value> =
            (0..MAX_GIFTS).map(|n| (format!("#标签{n}"), json!(true))).collect();
        for changes in [
            json!({ "../x": {} }),
            json!({ "heyu": { "hate": { "#白色": true } } }),
            json!({ "heyu": { "like": { "": true } } }),
            // By its name neither a tag nor a thing.
            json!({ "heyu": { "like": { "白色": true } } }),
            json!({ "heyu": { "love": { "地三鲜": true } } }),
            json!({ "heyu": { "like": { "#白色": 1 } } }),
            json!({ "heyu": { "like": ["#白色"] } }),
            json!({ "heyu": { "like": many } }),
        ] {
            assert!(update(&root, ACCOUNT, changes.clone()).is_err(), "{changes}");
        }
        let other = json!({ "bond": {} });
        assert!(update_in(&root, ACCOUNT, other.as_object().unwrap()).is_err());
        assert!(update(&root, "CN:../x", json!({})).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        for text in [
            r#"{"schema_version": 2, "found": {}}"#,
            r#"{"schema_version": 1}"#,
            r#"{"schema_version": 1, "found": {"heyu": {"love": {"2289": null}}}}"#,
            // The next change would drop what a later version added.
            r#"{"schema_version": 1, "found": {}, "later": {}}"#,
        ] {
            std::fs::write(&path, text).unwrap();
            assert!(update(&root, ACCOUNT, json!({ "tika": {} })).is_err(), "{text}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
