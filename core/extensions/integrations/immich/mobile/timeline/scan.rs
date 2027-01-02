use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

const STORAGE: &str = "storage";
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Photo {
    pub(crate) archived: Option<bool>,
    pub(crate) favorite: Option<bool>,
    pub(crate) rating: Option<i32>,
    pub(crate) checksum: Option<String>,
    pub(crate) id: String,
    pub(crate) original_file_name: String,
    pub(crate) file_created_at: Option<String>,
    pub(crate) thumbhash: Option<String>,
    pub(crate) width: Option<u32>,
    pub(crate) height: Option<u32>,
    pub(crate) version: String,
}

pub(crate) const PAGE_SIZE: u32 = 48;

#[derive(Serialize)]
pub struct Page {
    pub(crate) items: Vec<Photo>,
    pub(crate) more: bool,
}

pub(super) fn initialize(db: &Connection) -> Result<(), &'static str> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS catalog_cursor (
            scope TEXT NOT NULL, session TEXT NOT NULL, kind TEXT NOT NULL, ack TEXT NOT NULL,
            PRIMARY KEY(scope,session,kind)
        );
        CREATE TABLE IF NOT EXISTS catalog_preference (
            scope TEXT NOT NULL, checksum TEXT NOT NULL, asset TEXT NOT NULL,
            PRIMARY KEY(scope,checksum)
        );
        CREATE TABLE IF NOT EXISTS catalog_links (
           scope TEXT NOT NULL, session TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, other TEXT NOT NULL, value TEXT NOT NULL,
           PRIMARY KEY(scope,kind,id,other)
        );
        CREATE INDEX IF NOT EXISTS catalog_reverse ON catalog_links(scope,kind,other);
        CREATE TABLE IF NOT EXISTS catalog_assets (
            scope TEXT NOT NULL, session TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL,
            checksum TEXT, photo TEXT NOT NULL, state TEXT NOT NULL, edited INTEGER NOT NULL, stack TEXT,
            PRIMARY KEY(scope,id)
        );
        CREATE TRIGGER IF NOT EXISTS catalog_forget AFTER DELETE ON catalog_assets
          BEGIN UPDATE catalog_preference SET asset='' WHERE scope=OLD.scope AND asset=OLD.id; END;
        CREATE TRIGGER IF NOT EXISTS catalog_revalidate AFTER INSERT ON catalog_assets
          BEGIN UPDATE catalog_preference SET asset='' WHERE scope=NEW.scope AND asset=NEW.id
               AND (checksum IS NOT NEW.checksum OR NEW.state NOT IN ('timeline','archive') OR NEW.edited); END;
        CREATE INDEX IF NOT EXISTS catalog_stack ON catalog_assets(scope,stack);
        CREATE INDEX IF NOT EXISTS catalog_match ON catalog_assets(scope,checksum);
        CREATE INDEX IF NOT EXISTS catalog_capture ON catalog_assets(scope,lower(json_extract(photo,'$.originalFileName')));
        CREATE INDEX IF NOT EXISTS catalog_progress ON catalog_assets(scope,session);
        CREATE TABLE IF NOT EXISTS timeline (
            scope TEXT NOT NULL, id TEXT NOT NULL, taken TEXT NOT NULL, photo TEXT NOT NULL,
            PRIMARY KEY (scope, id)
        );
        CREATE TABLE IF NOT EXISTS mobile_hidden (
            scope TEXT NOT NULL, id TEXT NOT NULL, collection TEXT NOT NULL, taken TEXT NOT NULL, photo TEXT NOT NULL,
            PRIMARY KEY (scope, id)
        );
        CREATE TABLE IF NOT EXISTS mobile_favorites AS
            SELECT scope, id, photo FROM timeline WHERE json_extract(photo, '$.favorite')=1
            UNION SELECT scope, id, photo FROM mobile_hidden
            WHERE collection='archive' AND json_extract(photo, '$.favorite')=1;
        CREATE UNIQUE INDEX IF NOT EXISTS favorite_photo ON mobile_favorites(scope,id);
        CREATE TABLE IF NOT EXISTS originals (
            scope TEXT NOT NULL, cover TEXT NOT NULL, asset TEXT NOT NULL, filename TEXT NOT NULL,
            PRIMARY KEY (scope, cover)
        );
        CREATE TABLE IF NOT EXISTS mobile_versions (
            seq INTEGER PRIMARY KEY, scope TEXT NOT NULL, asset TEXT NOT NULL, job TEXT UNIQUE NOT NULL,
            state TEXT NOT NULL, done INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS pending_versions ON mobile_versions(scope,done,asset,seq);
        CREATE TABLE IF NOT EXISTS mobile_stacks (
            scope TEXT NOT NULL, cover TEXT NOT NULL, stack TEXT NOT NULL,
            PRIMARY KEY (scope, cover)
        );
        CREATE TABLE IF NOT EXISTS mobile_cache (
            scope TEXT NOT NULL, asset TEXT NOT NULL, bytes INTEGER NOT NULL, used INTEGER NOT NULL,
            PRIMARY KEY (scope, asset)
        );
        CREATE TABLE IF NOT EXISTS mobile_limits (
            scope TEXT PRIMARY KEY, gb INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS mobile_album_lists (
            scope TEXT NOT NULL, asset TEXT NOT NULL, albums TEXT NOT NULL,
            PRIMARY KEY (scope, asset)
        );
        CREATE TABLE IF NOT EXISTS offline_albums (
            scope TEXT NOT NULL, id TEXT NOT NULL, album TEXT NOT NULL,
            PRIMARY KEY (scope, id)
        );
        CREATE TABLE IF NOT EXISTS offline_album_members (
            scope TEXT NOT NULL, album TEXT NOT NULL, position INTEGER NOT NULL,
            photo TEXT NOT NULL, source TEXT,
            PRIMARY KEY (scope, album, position)
        );
        CREATE TEMP VIEW IF NOT EXISTS visible_album_members AS
            SELECT m.scope, m.album, m.position, m.source,
                CASE WHEN h.collection='archive' THEN json_set(m.photo, '$.archived', json('true'))
                    WHEN t.id IS NOT NULL AND json_type(t.photo, '$.archived')='false'
                        THEN json_set(m.photo, '$.archived', json('false'))
                    ELSE m.photo END AS photo
            FROM offline_album_members m
            LEFT JOIN mobile_hidden h ON h.scope=m.scope AND h.id=json_extract(m.photo,'$.id')
            LEFT JOIN timeline t ON t.scope=m.scope AND t.id=json_extract(m.photo,'$.id')
            WHERE h.collection IS NOT 'trash';
        CREATE TABLE IF NOT EXISTS offline_photos (
            scope TEXT NOT NULL, asset TEXT NOT NULL, owner TEXT NOT NULL, cover TEXT NOT NULL,
            version TEXT NOT NULL, thumbnail BLOB NOT NULL, preview BLOB NOT NULL, photo TEXT,
            PRIMARY KEY (scope, asset, owner)
        );
        CREATE INDEX IF NOT EXISTS offline_cover ON offline_photos(scope,cover);
        CREATE INDEX IF NOT EXISTS timeline_date ON timeline(scope, taken DESC, id DESC);",
    )
    .map_err(|_| STORAGE)?;

    // Pins must outlive a change of stack cover or removal from the timeline.
    // Older installs can still resolve their pins from the cached catalog.
    if !db
        .column_exists(None, "offline_photos", "photo")
        .map_err(|_| STORAGE)?
        && db
            .execute("ALTER TABLE offline_photos ADD COLUMN photo TEXT", [])
            .is_err()
        && !db
            .column_exists(None, "offline_photos", "photo")
            .map_err(|_| STORAGE)?
    {
        return Err(STORAGE);
    }
    Ok(())
}

pub(crate) fn pinned_photos(
    db: &Connection,
    scope: &str,
    mut available: impl FnMut(&Photo, &str) -> Result<bool, &'static str>,
) -> Result<Vec<Photo>, &'static str> {
    let mut statement = db.prepare(
        "SELECT p.asset, p.owner, p.version, COALESCE(t.photo, h.photo, p.photo,
            (SELECT m.photo FROM offline_album_members m WHERE m.scope=p.scope
              AND m.album=p.owner AND json_extract(m.photo,'$.id')=p.cover LIMIT 1))
         FROM offline_photos p
         JOIN originals o ON o.scope=p.scope AND o.cover=p.cover AND o.asset=p.asset
         LEFT JOIN timeline t ON t.scope=p.scope AND t.id=p.cover
         LEFT JOIN mobile_hidden h ON h.scope=p.scope AND h.id=p.cover
         WHERE p.scope=? AND h.collection IS NOT 'trash'
         AND length(p.thumbnail)>0 AND length(p.preview)>0
         AND (p.owner='' OR EXISTS (SELECT 1 FROM offline_albums a WHERE a.scope=p.scope AND a.id=p.owner))
         ORDER BY p.asset,p.owner"
    ).map_err(|_| STORAGE)?;
    let rows = statement
        .query_map([scope], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(|_| STORAGE)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| STORAGE)?;
    let mut photos = Vec::new();
    let mut previous = None;
    for (asset, owner, version, data) in rows {
        if previous.as_ref() == Some(&asset) {
            continue;
        }
        let Some(data) = data else {
            continue;
        };
        let mut photo: Photo = serde_json::from_str(&data).map_err(|_| STORAGE)?;
        photo.version = version;
        if available(&photo, &owner)? {
            photos.push(photo);
            previous = Some(asset);
        }
    }
    Ok(photos)
}

pub(crate) fn update_favorites(
    db: &Connection,
    scope: &str,
    items: &[Photo],
) -> Result<(), &'static str> {
    let mut add = db
        .prepare("INSERT OR REPLACE INTO mobile_favorites(scope,id,photo) VALUES (?,?,?)")
        .map_err(|_| STORAGE)?;
    let mut remove = db
        .prepare("DELETE FROM mobile_favorites WHERE scope=? AND id=?")
        .map_err(|_| STORAGE)?;
    for item in items {
        match item.favorite {
            Some(true) => add.execute(params![
                scope,
                item.id,
                serde_json::to_string(item).map_err(|_| STORAGE)?
            ]),
            Some(false) => remove.execute(params![scope, item.id]),
            None => continue,
        }
        .map_err(|_| STORAGE)?;
    }
    Ok(())
}

// Replace the previous snapshot only after the entire search has succeeded.
// A connection loss on a later page must not truncate offline favorites.
pub(crate) fn replace_favorites(
    db: &mut Connection,
    scope: &str,
    items: &[Photo],
) -> Result<(), &'static str> {
    let tx = db.transaction().map_err(|_| STORAGE)?;
    tx.execute("DELETE FROM mobile_favorites WHERE scope=?", [scope])
        .map_err(|_| STORAGE)?;
    update_favorites(&tx, scope, items)?;
    tx.commit().map_err(|_| STORAGE)
}

pub(crate) fn favorites(db: &Connection, scope: &str) -> Result<Vec<Photo>, &'static str> {
    let mut statement = db
        .prepare(
            "SELECT f.photo FROM mobile_favorites f
         LEFT JOIN mobile_hidden h ON h.scope=f.scope AND h.id=f.id
         WHERE f.scope=? AND h.collection IS NOT 'trash'",
        )
        .map_err(|_| STORAGE)?;
    statement
        .query_map([scope], |row| row.get::<_, String>(0))
        .map_err(|_| STORAGE)?
        .map(|row| serde_json::from_str(&row.map_err(|_| STORAGE)?).map_err(|_| STORAGE))
        .collect()
}

pub(crate) fn store(tx: &Connection, scope: &str, items: &[Photo]) -> Result<(), &'static str> {
    {
        let mut insert = tx
            .prepare("INSERT OR REPLACE INTO timeline (scope,id,taken,photo)
            SELECT ?1,?2,?3,?4 WHERE NOT EXISTS (SELECT 1 FROM mobile_hidden WHERE scope=?1 AND id=?2)")
            .map_err(|_| STORAGE)?;
        for photo in items {
            if photo.archived == Some(true) {
                continue;
            }
            let data = serde_json::to_string(photo).map_err(|_| STORAGE)?;
            insert
                .execute(params![
                    scope,
                    photo.id,
                    photo.file_created_at.as_deref().unwrap_or_default(),
                    data
                ])
                .map_err(|_| STORAGE)?;
        }
    }

    Ok(())
}

pub(super) fn read(
    db: &Connection,
    scope: &str,
    before: Option<&str>,
    page: u32,
    pages: u32,
) -> Result<Page, &'static str> {
    cached_photos(
        db,
        scope,
        before,
        page,
        pages,
        "SELECT photo FROM timeline WHERE scope=? AND (?2 IS NULL OR taken < ?2)
         ORDER BY taken DESC,id DESC LIMIT ? OFFSET ?",
    )
}

pub(crate) fn cached_photos(
    db: &Connection,
    scope: &str,
    filter: Option<&str>,
    page: u32,
    pages: u32,
    query: &str,
) -> Result<Page, &'static str> {
    let limit = i64::from(pages) * i64::from(PAGE_SIZE);
    let mut statement = db.prepare(query).map_err(|_| STORAGE)?;
    let rows = statement
        .query_map(
            params![
                scope,
                filter,
                limit + 1,
                i64::from(page - 1) * i64::from(PAGE_SIZE)
            ],
            |row| row.get::<_, String>(0),
        )
        .map_err(|_| STORAGE)?;
    let mut items = Vec::new();
    for row in rows {
        items.push(serde_json::from_str(&row.map_err(|_| STORAGE)?).map_err(|_| STORAGE)?);
    }
    let more = items.len() > limit as usize;
    items.truncate(limit as usize);
    Ok(Page { items, more })
}

// gallery_files belongs to the device and is deliberately excluded. Delete
// preferences after assets because the catalog_forget trigger touches them.
pub(crate) fn remove_account(db: &mut Connection, scope: &str) -> Result<(), &'static str> {
    let tx = db.transaction().map_err(|_| STORAGE)?;
    for table in [
        "catalog_cursor",
        "catalog_links",
        "catalog_assets",
        "catalog_preference",
        "timeline",
        "mobile_hidden",
        "mobile_favorites",
        "originals",
        "mobile_versions",
        "mobile_stacks",
        "mobile_cache",
        "mobile_limits",
        "mobile_album_lists",
        "offline_albums",
        "offline_album_members",
        "offline_photos",
    ] {
        tx.execute(&format!("DELETE FROM {table} WHERE scope=?"), [scope])
            .map_err(|_| STORAGE)?;
    }
    tx.commit().map_err(|_| STORAGE)
}
