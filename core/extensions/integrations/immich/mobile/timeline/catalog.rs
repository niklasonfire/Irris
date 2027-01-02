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

// The presentation cache may still name an asset after it was removed. Use
// the current stack link and each member's own catalog row for offline actions.
pub fn stack_members(
    db: &Connection,
    scope: &str,
    user: &str,
    requested: &str,
) -> Result<Vec<Photo>> {
    db.prepare(
        "SELECT a.photo FROM catalog_assets r
         JOIN catalog_links s ON s.scope=r.scope AND s.kind='stack' AND s.id=r.stack
         JOIN catalog_assets c ON c.scope=s.scope AND c.id=s.other AND c.stack=s.id
         JOIN catalog_assets a ON a.scope=s.scope AND a.stack=s.id
         WHERE r.scope=?1 AND r.id=?3 AND r.owner=?2 AND c.owner=?2 AND a.owner=?2
           AND r.state IN ('timeline','archive') AND c.state IN ('timeline','archive')
           AND a.state IN ('timeline','archive') AND json_extract(a.photo,'$.id')=a.id
         ORDER BY json_extract(a.photo,'$.fileCreatedAt') DESC,a.id DESC",
    )
    .map_err(|_| STORAGE)?
    .query_map(params![scope, user, requested], |row| {
        row.get::<_, String>(0)
    })
    .map_err(|_| STORAGE)?
    .map(|row| serde_json::from_str(&row.map_err(|_| STORAGE)?).map_err(|_| STORAGE))
    .collect()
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
    let visible=owned || !db.query_row("SELECT EXISTS(SELECT 1 FROM catalog_links WHERE scope=? AND kind='partner' AND id=? AND value='shared')",params![scope,owner],|r|r.get::<_,bool>(0)).map_err(|_| STORAGE)?;
    if state == "timeline" && visible {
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

// A confirmed move or an explicit collection page is already positive
// evidence, even before its sync event. Update every projection in the
// caller's transaction without losing stack and edit associations.
pub fn record_location(
    db: &Connection,
    scope: &str,
    session: &str,
    user: &str,
    state: &str,
    photos: &[Photo],
) -> Result<()> {
    for photo in photos {
        let encoded = serde_json::to_string(photo).map_err(|_| STORAGE)?;
        db.execute(
            "INSERT OR REPLACE INTO catalog_assets
                (scope,session,id,owner,checksum,photo,state,edited,stack)
             VALUES (?1,?2,?3,?4,?5,?6,?7,
               COALESCE((SELECT edited FROM catalog_assets WHERE scope=?1 AND id=?3),0),
               (SELECT stack FROM catalog_assets WHERE scope=?1 AND id=?3))",
            params![
                scope,
                session,
                photo.id,
                user,
                photo.checksum,
                encoded,
                state
            ],
        )
        .map_err(|_| STORAGE)?;
        clear_display(db, scope, &photo.id)?;
        if state != "timeline" {
            db.execute(
                "DELETE FROM mobile_stacks WHERE scope=? AND cover=?",
                params![scope, photo.id],
            )
            .map_err(|_| STORAGE)?;
            db.execute(
                "INSERT INTO mobile_hidden(scope,id,collection,taken,photo)
                 VALUES (?,?,?,?,?)",
                params![
                    scope,
                    photo.id,
                    state,
                    photo.file_created_at.as_deref().unwrap_or_default(),
                    encoded
                ],
            )
            .map_err(|_| STORAGE)?;
        }
    }
    if state != "trash" {
        scan::update_favorites(db, scope, photos)?;
    }
    if state == "timeline" {
        scan::store(db, scope, photos)?;
    }
    Ok(())
}

pub fn checkpoints(
    db: &Connection,
    scope: &str,
    session: &str,
) -> Result<BTreeMap<String, String>> {
    db.prepare("SELECT kind,ack FROM catalog_cursor WHERE scope=? AND session=?")
        .map_err(|_| STORAGE)?
        .query_map(params![scope, session], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|_| STORAGE)?
        .collect::<rusqlite::Result<_>>()
        .map_err(|_| STORAGE)
}

pub fn reset(db: &Connection, scope: &str) -> Result<()> {
    for sql in [
        "DELETE FROM catalog_cursor WHERE scope=?",
        "UPDATE catalog_assets SET session='' WHERE scope=?",
        "UPDATE catalog_links SET session='' WHERE scope=?",
    ] {
        db.execute(sql, [scope]).map_err(|_| STORAGE)?;
    }
    Ok(())
}

fn link(
    db: &Connection,
    scope: &str,
    session: &str,
    kind: &str,
    id: &str,
    other: &str,
    value: &str,
) -> Result<()> {
    db.execute("INSERT OR REPLACE INTO catalog_links(scope,session,kind,id,other,value) VALUES(?,?,?,?,?,?)",
        params![scope,session,kind,id,other,value]).map_err(|_| STORAGE)?;
    Ok(())
}

fn unlink(db: &Connection, scope: &str, kind: &str, id: &str, other: Option<&str>) -> Result<()> {
    db.execute("DELETE FROM catalog_links WHERE scope=?1 AND kind=?2 AND id=?3 AND (?4 IS NULL OR other=?4)",
        params![scope,kind,id,other]).map_err(|_| STORAGE)?;
    Ok(())
}

fn finish(db: &Connection, scope: &str, session: &str) -> Result<()> {
    // A rebuild is additive until the server explicitly completes its snapshot.
    for table in ["timeline", "mobile_hidden", "mobile_favorites"] {
        db.execute(
            &format!(
                "DELETE FROM {table} WHERE scope=?1 AND id IN (
          SELECT id FROM catalog_assets WHERE scope=?1 AND session!=?2)"
            ),
            params![scope, session],
        )
        .map_err(|_| STORAGE)?;
    }
    for table in ["catalog_assets", "catalog_links"] {
        db.execute(
            &format!("DELETE FROM {table} WHERE scope=? AND session!=?"),
            params![scope, session],
        )
        .map_err(|_| STORAGE)?;
    }
    db.execute("DELETE FROM catalog_assets WHERE scope=?1 AND state='shared'
        AND NOT EXISTS(SELECT 1 FROM catalog_links m WHERE m.scope=?1 AND m.kind='member' AND m.other=catalog_assets.id)",
        [scope]).map_err(|_| STORAGE)?;
    // Materialize known stacks without dropping local edits or unsynced exports.
    db.execute(
        "INSERT OR REPLACE INTO mobile_stacks(scope,cover,stack)
        SELECT c.scope,c.id,json_object('cover',json(c.photo),'members',json_group_array(a.id),
             'checksums',json_group_array(a.checksum) FILTER (WHERE a.checksum IS NOT NULL))
        FROM catalog_links s JOIN catalog_assets c ON c.scope=s.scope AND c.id=s.other
        JOIN catalog_assets a ON a.scope=s.scope AND a.stack=s.id AND a.state!='trash'
        WHERE s.scope=? AND s.kind='stack' AND c.state='timeline' GROUP BY c.id HAVING count(*)>1",
        [scope],
    )
    .map_err(|_| STORAGE)?;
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
    let mut previous = checkpoints(&tx, scope, session)?;
    for event in batch {
        let kind = field(event, "type")?;
        let ack = field(event, "ack")?;
        let (cursor, seq) = ack.split_once('|').ok_or(INVALID)?;
        if cursor.is_empty() || seq.is_empty() || (kind != "SyncAckV1" && cursor != kind) {
            return Err(INVALID);
        }
        if let Some(old) = previous.get(cursor) {
            if old.as_str() >= ack
                || (old.ends_with("|complete") && old.split('|').nth(1) == seq.split('|').next())
            {
                acks.insert(cursor, old.clone());
                continue;
            }
        }
        previous.insert(cursor.to_owned(), ack.to_owned());
        let data = &event["data"];
        match kind {
            "AssetV2" | "PartnerAssetV2" | "PartnerAssetBackfillV2" => {
                asset(&tx, scope, session, user, data, ack)?
            }
            "AssetDeleteV1" | "PartnerAssetDeleteV1" => {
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
                        WHERE scope=?2 AND id=?3 AND EXISTS(SELECT 1 FROM catalog_assets WHERE scope=?2 AND id=?3 AND owner=?4)"
                        ),
                        params![rating, scope, id,user],
                    )
                    .map_err(|_| STORAGE)?;
                }
            }
            "SyncResetV1" => {
                if batch.len() != 1 {
                    return Err(INVALID);
                }
                reset(&tx, scope)?;
                tx.commit().map_err(|_| STORAGE)?;
                return Ok(vec![ack.to_owned()]);
            }
            "SyncCompleteV1" => finish(&tx, scope, session)?,
            "SyncAckV1" => {}
            "PartnerV1" | "PartnerDeleteV1" => {
                let owner = field(data, "sharedById")?;
                if owner != user {
                    if kind == "PartnerDeleteV1" {
                        tx.execute("DELETE FROM timeline WHERE scope=?1 AND id IN (SELECT id FROM catalog_assets WHERE scope=?1 AND owner=?2)",params![scope,owner]).map_err(|_| STORAGE)?;
                        tx.execute(
                            "DELETE FROM catalog_assets WHERE scope=? AND owner=?",
                            params![scope, owner],
                        )
                        .map_err(|_| STORAGE)?;
                        unlink(&tx, scope, "partner", owner, None)?;
                    } else {
                        let visible = data["inTimeline"] == true;
                        link(
                            &tx,
                            scope,
                            session,
                            "partner",
                            owner,
                            "",
                            if visible { "timeline" } else { "shared" },
                        )?;
                        if !visible {
                            tx.execute("DELETE FROM timeline WHERE scope=?1 AND id IN (SELECT id FROM catalog_assets WHERE scope=?1 AND owner=?2)",params![scope,owner]).map_err(|_| STORAGE)?;
                        } else {
                            tx.execute("INSERT OR REPLACE INTO timeline(scope,id,taken,photo)
                                SELECT scope,id,coalesce(json_extract(photo,'$.fileCreatedAt'),''),photo FROM catalog_assets
                                WHERE scope=? AND owner=? AND state='timeline'",params![scope,owner]).map_err(|_| STORAGE)?;
                        }
                    }
                }
            }
            "AlbumAssetCreateV2" | "AlbumAssetUpdateV2" | "AlbumAssetBackfillV2" => {
                let id = field(data, "id")?;
                let known:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM catalog_assets WHERE scope=? AND id=? AND session=? AND state!='shared')",params![scope,id,session],|r|r.get(0)).map_err(|_| STORAGE)?;
                if !known && data["ownerId"] != user {
                    let mut shared = data.clone();
                    shared["visibility"] = Value::String("shared".into());
                    asset(&tx, scope, session, user, &shared, ack)?;
                }
            }
            "AlbumV2" | "AlbumV3" => link(
                &tx,
                scope,
                session,
                "album",
                field(data, "id")?,
                "",
                field(data, "name")?,
            )?,
            "AlbumDeleteV1" => {
                let album = field(data, "albumId")?;
                unlink(&tx, scope, "album", album, None)?;
                unlink(&tx, scope, "member", album, None)?;
            }
            "AlbumToAssetV1" | "AlbumToAssetBackfillV1" => link(
                &tx,
                scope,
                session,
                "member",
                field(data, "albumId")?,
                field(data, "assetId")?,
                "",
            )?,
            "AlbumToAssetDeleteV1" => unlink(
                &tx,
                scope,
                "member",
                field(data, "albumId")?,
                Some(field(data, "assetId")?),
            )?,
            "StackV1"
            | "PartnerStackV1"
            | "PartnerStackBackfillV1"
            | "StackDeleteV1"
            | "PartnerStackDeleteV1" => {
                let deleted = kind.contains("Delete");
                let id = field(data, if deleted { "stackId" } else { "id" })?;
                tx.execute("DELETE FROM mobile_stacks WHERE scope=?1 AND cover IN (SELECT other FROM catalog_links WHERE scope=?1 AND kind='stack' AND id=?2)",params![scope,id]).map_err(|_| STORAGE)?;
                unlink(&tx, scope, "stack", id, None)?;
                if !deleted {
                    link(
                        &tx,
                        scope,
                        session,
                        "stack",
                        id,
                        field(data, "primaryAssetId")?,
                        "",
                    )?;
                }
            }
            "AssetEditV1" | "AssetEditDeleteV1" => {
                let id = field(
                    data,
                    if kind == "AssetEditV1" {
                        "id"
                    } else {
                        "editId"
                    },
                )?;
                if kind == "AssetEditV1" {
                    link(
                        &tx,
                        scope,
                        session,
                        "edit",
                        id,
                        field(data, "assetId")?,
                        ack,
                    )?;
                } else {
                    unlink(&tx, scope, "edit", id, None)?;
                }
            }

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
    let mut albums = db
        .prepare(
            "SELECT a.value FROM catalog_links m JOIN catalog_links a
      ON a.scope=m.scope AND a.kind='album' AND a.id=m.id
      WHERE m.scope=? AND m.kind='member' AND m.other=? ORDER BY a.value",
        )
        .map_err(|_| STORAGE)?;
    let mut copies = Vec::new();
    while let Some(row) = rows.next().map_err(|_| STORAGE)? {
        let mut photo: Value = serde_json::from_str(&row.get::<_, String>(0).map_err(|_| STORAGE)?)
            .map_err(|_| STORAGE)?;
        photo["owned"] = Value::Bool(row.get::<_, String>(1).map_err(|_| STORAGE)? == user);
        photo["state"] = Value::String(row.get(2).map_err(|_| STORAGE)?);
        photo["edited"] = Value::Bool(row.get(3).map_err(|_| STORAGE)?);
        photo["albums"] = Value::Array(
            albums
                .query_map(params![scope, field(&photo, "id")?], |r| {
                    r.get::<_, String>(0).map(Value::String)
                })
                .map_err(|_| STORAGE)?
                .collect::<rusqlite::Result<_>>()
                .map_err(|_| STORAGE)?,
        );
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
