//! The records that each account has one of and that the clients edit: which there are, and the one
//! way in for the desktop and the web. What a record holds is told in its own module.
use std::path::Path;

use serde_json::{Map, Value};

use super::account_rules::requested_key;
use super::neighbors;
use maapetit_storage::get_app_data_dir;

/// A record, by the name the clients ask for. A new one needs no commands, routes or event of its own.
#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AccountRecord {
    Neighbors,
}

impl AccountRecord {
    fn read(self, root: &Path, account_key: Option<&str>) -> Result<Value, String> {
        match self {
            Self::Neighbors => neighbors::read_in(root, account_key),
        }
    }

    /// The record after the changes, and whether the account's backpack changed, too.
    fn update(
        self,
        root: &Path,
        account_key: &str,
        changes: &Map<String, Value>,
    ) -> Result<(Value, bool), String> {
        match self {
            Self::Neighbors => neighbors::update_in(root, account_key, changes),
        }
    }
}

/// Why a record is not shown.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccountRecordError {
    /// What the request names is no account.
    InvalidAccount(String),
    Unreadable(String),
}

impl std::fmt::Display for AccountRecordError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidAccount(reason) | Self::Unreadable(reason) => f.write_str(reason),
        }
    }
}

impl std::error::Error for AccountRecordError {}

/// One account's record (the current account without a key) and the accounts the client can switch to.
pub async fn get_account_record(
    record: AccountRecord,
    account_key: Option<String>,
) -> Result<Value, AccountRecordError> {
    let key = requested_key(account_key.as_deref()).map_err(AccountRecordError::InvalidAccount)?;
    let root = get_app_data_dir().map_err(AccountRecordError::Unreadable)?;
    tokio::task::spawn_blocking(move || record.read(&root, key.as_deref()))
        .await
        .map_err(|error| error.to_string())
        .and_then(|read| read)
        .map_err(AccountRecordError::Unreadable)
}

/// Apply the changes, then call `notify` so other clients reload, with whether the backpack changed, too.
pub async fn update_account_record(
    notify: impl FnOnce(bool),
    record: AccountRecord,
    account_key: String,
    changes: Map<String, Value>,
) -> Result<Value, String> {
    let root = get_app_data_dir()?;
    let (result, backpack) =
        tokio::task::spawn_blocking(move || record.update(&root, &account_key, &changes))
            .await
            .map_err(|error| error.to_string())??;
    notify(backpack);
    Ok(result)
}
