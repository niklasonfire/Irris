use super::scan::{self, Photo};
use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

const STORAGE: &str = "storage";
const INVALID: &str = "invalid";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Serialize)]
pub struct Progress {
    pub count: i64,
    pub complete: bool,
}

pub fn progress(db: &Connection, scope: &str, session: &str) -> Result<Progress> {
    db.query_row(
        "SELECT COUNT(*), EXISTS(SELECT 1 FROM catalog_cursor
              WHERE scope=?1 AND session=?2 AND kind='SyncCompleteV1')
         FROM catalog_assets WHERE scope=?1 AND session=?2",
        params![scope, session],
        |r| {
            Ok(Progress {
                count: r.get(0)?,
                complete: r.get(1)?,
            })
        },
    )
    .map_err(|_| STORAGE)
}

fn field<'a>(data: &'a Value, key: &str) -> Result<&'a str> {
    data[key].as_str().filter(|s| !s.is_empty()).ok_or(INVALID)
}

fn asset(
    db: &Connection,
    scope: &str,
    session: &str,
    user: &str,
    data: &Value,
    ack: &str,
) -> Result<()> {
    if field(data, "type")? != "IMAGE" {
        return Ok(());
    }
    let id = field(data, "id")?;
    let owner = field(data, "ownerId")?;
    let owned = owner == user;
    let visibility = field(data, "visibility")?;
    let state = if !data["deletedAt"].is_null() {
        "trash"
    } else {
        visibility
    };
    let mut value = data.clone();
    value["version"] = Value::String(ack.to_owned());
    value["favorite"] = if owned {
        data["isFavorite"].clone()
    } else {
        Value::Null
    };
    value["archived"] = if owned {
        Value::Bool(visibility == "archive")
    } else {
        Value::Null
    };
    let mut photo: Photo = serde_json::from_value(value).map_err(|_| INVALID)?;
    photo.rating = db.query_row(
        "SELECT (SELECT json_extract(photo,'$.rating') FROM catalog_assets WHERE scope=? AND id=?)",
        params![scope,id], |row| row.get(0)).map_err(|_| STORAGE)?;
    let encoded = serde_json::to_string(&photo).map_err(|_| STORAGE)?;
    db.execute(
        "INSERT OR REPLACE INTO catalog_assets
        (scope,session,id,owner,checksum,photo,state,edited,stack)
        VALUES(?,?,?,?,?,?,?,?,?)",
        params![
            scope,
            session,
            id,
            owner,
            photo.checksum,
            encoded,
            state,
            data["isEdited"].as_bool().unwrap_or(false),
            data["stackId"].as_str()
        ],
    )
    .map_err(|_| STORAGE)?;
    clear_display(db, scope, id)?;
    if state == "timeline" {
        scan::store(db, scope, std::slice::from_ref(&photo))?;
    } else if owned && matches!(state, "archive" | "trash") {
        db.execute(
            "INSERT OR REPLACE INTO mobile_hidden(scope,id,collection,taken,photo)
            VALUES(?,?,?,?,?)",
            params![
                scope,
                id,
                state,
                photo.file_created_at.as_deref().unwrap_or_default(),
                encoded
            ],
        )
        .map_err(|_| STORAGE)?;
    }
    if matches!(state, "archive" | "timeline") {
        scan::update_favorites(db, scope, &[photo])?;
    }
    Ok(())
}

fn clear_display(db: &Connection, scope: &str, id: &str) -> Result<()> {
    for table in ["timeline", "mobile_hidden", "mobile_favorites"] {
        db.execute(
            &format!("DELETE FROM {table} WHERE scope=? AND id=?"),
            params![scope, id],
        )
        .map_err(|_| STORAGE)?;
    }
    Ok(())
}

// The caller may acknowledge exactly these cursors only after commit. Never infer
// coverage from the end of the HTTP body or the number of records in a batch.
pub fn apply_batch(
    db: &mut Connection,
    scope: &str,
    session: &str,
    user: &str,
    batch: &[Value],
) -> Result<Vec<String>> {
    let tx = db.transaction().map_err(|_| STORAGE)?;
    let mut acks = BTreeMap::new();
    for event in batch {
        let kind = field(event, "type")?;
        let ack = field(event, "ack")?;
        let (cursor, seq) = ack.split_once('|').ok_or(INVALID)?;
        if cursor.is_empty() || seq.is_empty() || (kind != "SyncAckV1" && cursor != kind) {
            return Err(INVALID);
        }
        let data = &event["data"];
        match kind {
            "AssetV2" => asset(&tx, scope, session, user, data, ack)?,
            "AssetDeleteV1" => {
                let id = field(data, "assetId")?;
                clear_display(&tx, scope, id)?;
                tx.execute(
                    "DELETE FROM catalog_assets WHERE scope=? AND id=?",
                    params![scope, id],
                )
                .map_err(|_| STORAGE)?;
            }
            "AssetExifV1" => {
                let id = field(data, "assetId")?;
                let rating = data["rating"].as_i64().unwrap_or(0);
                for table in [
                    "catalog_assets",
                    "timeline",
                    "mobile_hidden",
                    "mobile_favorites",
                ] {
                    tx.execute(
                        &format!(
                            "UPDATE {table} SET photo=json_set(photo,'$.rating',?)
                        WHERE scope=? AND id=? AND json_type(photo,'$.favorite')!='null'"
                        ),
                        params![rating, scope, id],
                    )
                    .map_err(|_| STORAGE)?;
                }
            }
            "SyncCompleteV1" | "SyncAckV1" => {}
            _ => return Err(INVALID),
        }
        acks.insert(cursor, ack.to_owned());
    }
    for (kind, ack) in &acks {
        tx.execute(
            "INSERT OR REPLACE INTO catalog_cursor(scope,session,kind,ack) VALUES(?,?,?,?)",
            params![scope, session, kind, ack],
        )
        .map_err(|_| STORAGE)?;
    }
    tx.commit().map_err(|_| STORAGE)?;
    Ok(acks.into_values().collect())
}

#[derive(Serialize)]
pub struct Evidence {
    pub complete: bool,
    pub copies: Vec<Value>,
    pub preferences: BTreeMap<String, String>,
}

pub fn matches(
    db: &Connection,
    scope: &str,
    session: &str,
    user: &str,
    checksums: &[String],
    names: &[String],
) -> Result<Evidence> {
    let hashes = serde_json::to_string(checksums).map_err(|_| STORAGE)?;
    let names = serde_json::to_string(names).map_err(|_| STORAGE)?;
    let mut statement=db.prepare(
        "SELECT photo,owner,state,edited FROM catalog_assets WHERE scope=?1 AND checksum IN
            (SELECT value FROM json_each(?2))
         UNION SELECT photo,owner,state,edited FROM catalog_assets WHERE scope=?1
            AND lower(json_extract(photo,'$.originalFileName')) IN (SELECT lower(value) FROM json_each(?3))
         ORDER BY photo").map_err(|_| STORAGE)?;
    let mut rows = statement
        .query(params![scope, hashes, names])
        .map_err(|_| STORAGE)?;
    let mut copies = Vec::new();
    while let Some(row) = rows.next().map_err(|_| STORAGE)? {
        let mut photo: Value = serde_json::from_str(&row.get::<_, String>(0).map_err(|_| STORAGE)?)
            .map_err(|_| STORAGE)?;
        photo["owned"] = Value::Bool(row.get::<_, String>(1).map_err(|_| STORAGE)? == user);
        photo["state"] = Value::String(row.get(2).map_err(|_| STORAGE)?);
        photo["edited"] = Value::Bool(row.get(3).map_err(|_| STORAGE)?);
        copies.push(photo);
    }
    let preferences=db.prepare("SELECT checksum,asset FROM catalog_preference WHERE scope=? AND checksum IN (SELECT value FROM json_each(?))")
        .map_err(|_| STORAGE)?.query_map(params![scope,hashes], |r| Ok((r.get(0)?,r.get(1)?)))
        .map_err(|_| STORAGE)?.collect::<rusqlite::Result<_>>().map_err(|_| STORAGE)?;
    Ok(Evidence {
        preferences,
        complete: progress(db, scope, session)?.complete,
        copies,
    })
}

// An invalidated preference retains only a marker. A remaining identical copy
// must not silently inherit permission to receive subsequent changes.
pub fn prefer(
    db: &mut Connection,
    scope: &str,
    user: &str,
    checksum: &str,
    asset: &str,
    expected: &[String],
) -> Result<()> {
    let tx = db.transaction().map_err(|_| STORAGE)?;
    let eligible=tx.prepare("SELECT id FROM catalog_assets WHERE scope=? AND owner=? AND checksum=? AND edited=0 AND state IN ('timeline','archive') ORDER BY id")
        .map_err(|_| STORAGE)?.query_map(params![scope,user,checksum],|r|r.get(0))
        .map_err(|_| STORAGE)?.collect::<rusqlite::Result<Vec<String>>>().map_err(|_| STORAGE)?;
    if eligible != expected || !eligible.iter().any(|id| id == asset) {
        return Err("changed");
    }
    tx.execute(
        "INSERT OR REPLACE INTO catalog_preference VALUES(?,?,?)",
        params![scope, checksum, asset],
    )
    .map_err(|_| STORAGE)?;
    tx.commit().map_err(|_| STORAGE)
}
