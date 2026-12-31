use super::{
    super::{client::Album, config, sync},
    Photo, STORAGE, active_session, cached_image,
    edits::{self, Original, Source},
    request_error, timeline,
};
use crate::{
    adjustments::mobile_resources,
    decode::formats::is_supported_image_file,
    metadata::{
        history,
        sidecar::{ImageMetadata, get_primary_sidecar_path, lock_sidecar},
    },
};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::AppHandle;

type Result<T> = std::result::Result<T, &'static str>;
static EDITING: Mutex<Option<PathBuf>> = Mutex::new(None);

pub(super) fn editing(original: &Original) {
    *EDITING.lock().unwrap() = Some(original.path.clone());
}

fn cached_size(row: &rusqlite::Row<'_>, column: usize) -> rusqlite::Result<u64> {
    let n = row.get::<_, i64>(column)?;
    u64::try_from(n).map_err(|_| rusqlite::Error::IntegralValueOutOfRange(column, n))
}

pub(super) fn complete(app: &AppHandle, scope: &str, original: &Original) -> Result<bool> {
    complete_in(&timeline::index(app)?, scope, original)
}

fn complete_in(db: &rusqlite::Connection, scope: &str, original: &Original) -> Result<bool> {
    let Ok(meta) = original.path.metadata() else {
        return Ok(false);
    };
    if !meta.is_file() || meta.len() == 0 {
        return Ok(false);
    }
    let bytes = db
        .query_row(
            "SELECT bytes FROM mobile_cache WHERE scope=? AND asset=?",
            params![scope, original.asset_id],
            |row| cached_size(row, 0),
        )
        .optional()
        .map_err(|_| STORAGE)?;
    Ok(bytes.is_none_or(|size| size == meta.len()))
}

pub(super) fn record(app: &AppHandle, scope: &str, original: &Original) -> Result<()> {
    let length = original.path.metadata().map_err(|_| STORAGE)?.len();
    timeline::index(app)?
        .execute(
            "INSERT OR REPLACE INTO mobile_cache(scope,asset,bytes,used) VALUES (?,?,?,?)",
            params![
                scope,
                original.asset_id,
                i64::try_from(length).map_err(|_| STORAGE)?,
                chrono::Utc::now().timestamp_millis()
            ],
        )
        .map_err(|_| STORAGE)?;
    Ok(())
}

#[derive(Serialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub enum Plan {
    Choices {
        choices: Vec<Photo>,
    },
    Download {
        source_id: String,
        size: Option<u64>,
    },
}

#[tauri::command]
pub async fn mobile_immich_prepare_pin(
    app_handle: AppHandle,
    scope: String,
    asset_id: String,
    source_id: Option<String>,
) -> Result<Plan> {
    match edits::source(&app_handle, &scope, &asset_id, source_id.as_deref()).await? {
        Source::Choices(choices) => Ok(Plan::Choices { choices }),
        Source::Original(original) => {
            let size = if complete(&app_handle, &scope, &original)? {
                Some(0)
            } else {
                active_session(&scope)?
                    .ok_or("offline")?
                    .asset(&original.asset_id)
                    .await
                    .map_err(request_error)?
                    .exif_info
                    .and_then(|info| info.bytes)
                    .filter(|n| *n > 0)
            };
            active_session(&scope)?;
            Ok(Plan::Download {
                source_id: original.asset_id,
                size,
            })
        }
    }
}

pub(super) fn image(
    app: &AppHandle,
    scope: &str,
    cover: &str,
    version: &str,
    size: &str,
    offline: bool,
) -> Result<Option<Vec<u8>>> {
    timeline::index(app)?
        .query_row(
            "SELECT CASE WHEN ?1='preview' THEN preview ELSE thumbnail END FROM offline_photos
        WHERE scope=?2 AND ((cover=?3 AND version=?4) OR
        (?5 AND asset=(SELECT asset FROM originals WHERE scope=?2 AND cover=?3)))
        ORDER BY cover=?3 DESC,version=?4 DESC LIMIT 1",
            params![size, scope, cover, version, offline],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| STORAGE)
}

pub(super) async fn pin(
    app: &AppHandle,
    scope: &str,
    original: &Original,
    photo: &Photo,
    owner: &str,
) -> Result<()> {
    let client = active_session(scope)?;
    let thumbnail = cached_image(
        app,
        client.as_deref(),
        scope,
        &photo.id,
        &photo.version,
        "thumbnail",
        false,
        false,
    )
    .await?;
    let preview = cached_image(
        app,
        client.as_deref(),
        scope,
        &photo.id,
        &photo.version,
        "preview",
        false,
        false,
    )
    .await?;
    active_session(scope)?;
    if photo.archived != Some(true) {
        timeline::remember(app, scope, std::slice::from_ref(photo), None)?;
    }
    let saved = timeline::index(app)?.execute(
        "INSERT OR REPLACE INTO offline_photos(scope,asset,owner,cover,version,thumbnail,preview,photo)
         SELECT ?1,?2,?3,?4,?5,?6,?7,?8 WHERE ?3='' OR EXISTS(
             SELECT 1 FROM offline_albums WHERE scope=?1 AND id=?3)",
        params![scope, original.asset_id, owner, photo.id, photo.version, thumbnail, preview, serde_json::to_string(photo).map_err(|_| STORAGE)?],
    ).map_err(|_| STORAGE)?;
    if saved == 0 {
        return Err("canceled");
    }
    Ok(())
}

#[tauri::command]
pub async fn mobile_immich_pin_status(
    app_handle: AppHandle,
    scope: String,
    photo: Photo,
) -> Result<Option<Vec<String>>> {
    tauri::async_runtime::spawn_blocking(move || {
        let db = timeline::index(&app_handle)?;
        let root = edits::root(&app_handle, &scope)?;
        let mut missing = Vec::new();
        let pinned = inspect_member(&db, &root, &scope, "", &photo, None, &mut missing)?;
        active_session(&scope)?;
        Ok(pinned.then(|| missing.into_iter().map(|(_, item)| item).collect()))
    })
    .await
    .map_err(|_| STORAGE)?
}

#[tauri::command]
pub async fn mobile_immich_unpin(
    app_handle: AppHandle,
    scope: String,
    asset_id: String,
) -> Result<()> {
    let original = edits::lookup(&app_handle, &scope, &asset_id)?.ok_or("invalid")?;
    let _guard = original.lock().await;
    timeline::index(&app_handle)?
        .execute(
            "DELETE FROM offline_photos WHERE scope=? AND asset=? AND owner=''",
            params![scope, original.asset_id],
        )
        .map_err(|_| STORAGE)?;
    Ok(())
}

#[derive(Serialize)]
pub struct Cache {
    limit: u32,
    bytes: u64,
}

fn disposable(original: &Original) -> Result<bool> {
    let outputs = original.path.with_file_name(".mobile-outputs");
    if EDITING.lock().unwrap().as_ref() == Some(&original.path)
        || original
            .path
            .with_file_name(edits::CONFLICT)
            .try_exists()
            .map_err(|_| STORAGE)?
        || (outputs.try_exists().map_err(|_| STORAGE)?
            && outputs.read_dir().map_err(|_| STORAGE)?.next().is_some())
    {
        return Ok(false);
    }
    let base =
        fs::read_to_string(original.path.with_file_name(edits::BASE)).map_err(|_| STORAGE)?;
    Ok(sync::fingerprint(&original.local()?) == base)
}

pub(super) fn cache_limit_gb(
    app: &AppHandle,
    db: &rusqlite::Connection,
    scope: &str,
) -> Result<u32> {
    Ok(db
        .query_row(
            "SELECT gb FROM mobile_limits WHERE scope=?",
            [scope],
            |row| row.get::<_, u32>(0),
        )
        .optional()
        .map_err(|_| STORAGE)?
        .unwrap_or_else(|| config::load(app).cache_limit_gb))
}

#[tauri::command]
pub async fn mobile_immich_cache(
    app_handle: AppHandle,
    scope: String,
    limit: Option<u32>,
    clear: Option<bool>,
    closed: Option<String>,
) -> Result<Cache> {
    let root = edits::root(&app_handle, &scope)?;
    if let Some(asset_id) = closed
        && let Some(original) = edits::lookup(&app_handle, &scope, &asset_id)?
    {
        let mut current = EDITING.lock().unwrap();
        if current.as_ref() == Some(&original.path) {
            *current = None;
        }
    }
    let (limit, files) = {
        let db = timeline::index(&app_handle)?;
        if let Some(gb) = limit {
            super::idle::invalidate();
            db.execute(
                "INSERT OR REPLACE INTO mobile_limits(scope,gb) VALUES (?,?)",
                params![scope, gb],
            )
            .map_err(|_| STORAGE)?;
        }
        let limit = cache_limit_gb(&app_handle, &db, &scope)?;
        let mut stmt = db
            .prepare(
                "SELECT c.asset,o.filename,c.bytes FROM mobile_cache c JOIN originals o
            ON c.scope=o.scope AND c.asset=o.asset AND o.cover=o.asset WHERE c.scope=?
            AND NOT EXISTS(SELECT 1 FROM offline_photos p WHERE p.scope=c.scope AND p.asset=c.asset)
            ORDER BY c.used",
            )
            .map_err(|_| STORAGE)?;
        let files = stmt
            .query_map([&scope], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    cached_size(row, 2)?,
                ))
            })
            .map_err(|_| STORAGE)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|_| STORAGE)?;
        (limit, files)
    };
    let target = if clear.unwrap_or(false) {
        0
    } else {
        u64::from(limit) << 30
    };
    let mut bytes = files.iter().map(|(_, _, size)| *size).sum::<u64>();
    for (asset_id, filename, size) in files {
        if bytes <= target {
            break;
        }
        if !super::is_asset_id(&asset_id)
            || filename.contains('/')
            || !is_supported_image_file(&filename)
        {
            continue;
        }
        let original = Original {
            path: root.join(&asset_id).join(filename),
            asset_id,
        };
        let _guard = original.lock().await;
        active_session(&scope)?;
        let db = timeline::index(&app_handle)?;
        let pinned = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM offline_photos WHERE scope=? AND asset=?)",
                params![scope, original.asset_id],
                |row| row.get::<_, bool>(0),
            )
            .map_err(|_| STORAGE)?;
        if pinned {
            continue;
        }
        let _sidecar = lock_sidecar(&get_primary_sidecar_path(&original.path));
        if original.path.try_exists().map_err(|_| STORAGE)? {
            if !disposable(&original).unwrap_or(false) {
                continue;
            }
            fs::remove_file(&original.path).map_err(|_| STORAGE)?;
        }
        db.execute(
            "DELETE FROM mobile_cache WHERE scope=? AND asset=?",
            params![scope, original.asset_id],
        )
        .map_err(|_| STORAGE)?;
        bytes = bytes.saturating_sub(size);
    }
    Ok(Cache { limit, bytes })
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    photo: Photo,
    source_id: Option<String>,
}

#[derive(Serialize)]
pub struct AlbumStatus {
    album: Album,
    pending: Vec<Member>,
    missing: Vec<(String, String)>,
    cover: Option<Photo>,
}

#[tauri::command]
pub async fn mobile_immich_set_album(
    app_handle: AppHandle,
    scope: String,
    album: Album,
    members: Option<Vec<Member>>,
) -> Result<()> {
    active_session(&scope)?;
    if album.id.is_empty() {
        return Err("invalid");
    }
    let mut db = timeline::index(&app_handle)?;
    let tx = db.transaction().map_err(|_| STORAGE)?;
    if let Some(items) = members {
        if items.is_empty() {
            return Err("invalid");
        }
        tx.execute(
            "INSERT INTO offline_albums(scope,id,album) VALUES (?,?,?)",
            params![
                scope,
                album.id,
                serde_json::to_string(&album).map_err(|_| STORAGE)?,
            ],
        )
        .map_err(|_| STORAGE)?;
        let mut insert=tx.prepare("INSERT INTO offline_album_members(scope,album,position,photo,source) VALUES (?,?,?,?,?)").map_err(|_| STORAGE)?;
        for (index, item) in items.iter().enumerate() {
            insert
                .execute(params![
                    scope,
                    album.id,
                    index as i64,
                    serde_json::to_string(&item.photo).map_err(|_| STORAGE)?,
                    item.source_id
                ])
                .map_err(|_| STORAGE)?;
        }
    } else {
        tx.execute(
            "DELETE FROM offline_album_members WHERE scope=? AND album=?",
            params![scope, album.id],
        )
        .map_err(|_| STORAGE)?;
        tx.execute(
            "DELETE FROM offline_albums WHERE scope=? AND id=?",
            params![scope, album.id],
        )
        .map_err(|_| STORAGE)?;
        tx.execute(
            "DELETE FROM offline_photos WHERE scope=? AND owner=?",
            params![scope, album.id],
        )
        .map_err(|_| STORAGE)?;
    }
    tx.commit().map_err(|_| STORAGE)
}

fn inspect_member(
    db: &rusqlite::Connection,
    root: &std::path::Path,
    scope: &str,
    owner: &str,
    photo: &Photo,
    source_id: Option<&str>,
    missing: &mut Vec<(String, String)>,
) -> Result<bool> {
    let Some(original) = edits::lookup_in(db, root, scope, &photo.id)? else {
        return Ok(false);
    };
    if source_id.is_some_and(|id| id != original.asset_id) || !complete_in(db, scope, &original)? {
        return Ok(false);
    }
    let pinned: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM offline_photos WHERE scope=? AND asset=? AND owner=? AND cover=? AND version=? AND length(thumbnail)>0 AND length(preview)>0)",
        params![scope, original.asset_id, owner, photo.id, photo.version], |row| row.get(0),
    ).map_err(|_| STORAGE)?;
    if !pinned {
        return Ok(false);
    }
    let metadata: ImageMetadata = {
        let sidecar = get_primary_sidecar_path(&original.path);
        let _guard = lock_sidecar(&sidecar);
        let Ok(base) = fs::read_to_string(original.path.with_file_name(edits::BASE)) else {
            return Ok(false);
        };
        if !sidecar.is_file() && base != sync::fingerprint(&serde_json::json!({})) {
            return Ok(false);
        }
        let Ok(data) = original
            .local()
            .and_then(|v| serde_json::from_value(v).map_err(|_| STORAGE))
        else {
            return Ok(false);
        };
        data
    };
    let path = original.path.to_string_lossy();
    let mut check = |settings: &serde_json::Value| {
        if let Err(reference) = mobile_resources::fingerprint(&path, settings) {
            let issue = (photo.original_file_name.clone(), reference);
            if !missing.contains(&issue) {
                missing.push(issue);
            }
        }
    };
    check(&metadata.adjustments);
    for snapshot in &metadata.snapshots {
        if let Some(settings) = history::snapshot_adjustments(&metadata, &snapshot.id) {
            check(&settings);
        }
    }
    Ok(true)
}

pub(super) async fn pinned_photos(app: &AppHandle, scope: &str) -> Result<Vec<Photo>> {
    let app = app.clone();
    let scope = scope.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let root = edits::root(&app, &scope)?;
        let db = timeline::index(&app)?;
        timeline::scan::pinned_photos(&db, &scope, |photo, owner| {
            inspect_member(&db, &root, &scope, owner, photo, None, &mut Vec::new())
        })
    })
    .await
    .map_err(|_| STORAGE)?
}

#[tauri::command]
pub async fn mobile_immich_offline_albums(
    app_handle: AppHandle,
    scope: String,
) -> Result<Vec<AlbumStatus>> {
    tauri::async_runtime::spawn_blocking(move || album_status(app_handle, scope))
        .await
        .map_err(|_| STORAGE)?
}

fn album_status(app_handle: AppHandle, scope: String) -> Result<Vec<AlbumStatus>> {
    let root = edits::root(&app_handle, &scope)?;
    let db = timeline::index(&app_handle)?;
    let mut stmt = db
        .prepare("SELECT album FROM offline_albums WHERE scope=?")
        .map_err(|_| STORAGE)?;
    let albums = stmt
        .query_map([&scope], |row| row.get::<_, String>(0))
        .map_err(|_| STORAGE)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| STORAGE)?;
    let mut result = Vec::new();
    for row in albums {
        let mut album: Album = serde_json::from_str(&row).map_err(|_| STORAGE)?;
        let mut stmt=db.prepare("SELECT photo,source FROM visible_album_members WHERE scope=? AND album=? ORDER BY position").map_err(|_| STORAGE)?;
        let items = stmt
            .query_map(params![scope, album.id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })
            .map_err(|_| STORAGE)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|_| STORAGE)?;
        album.asset_count = items.len() as u64;
        let mut pending = Vec::new();
        let mut missing = Vec::new();
        let mut cover = None;
        for (data, source_id) in items {
            let member = Member {
                photo: serde_json::from_str(&data).map_err(|_| STORAGE)?,
                source_id,
            };
            if !inspect_member(
                &db,
                &root,
                &scope,
                &album.id,
                &member.photo,
                member.source_id.as_deref(),
                &mut missing,
            )? {
                pending.push(member);
            } else if cover.is_none()
                || album.album_thumbnail_asset_id.as_ref() == Some(&member.photo.id)
            {
                cover = Some(member.photo);
            }
        }
        result.push(AlbumStatus {
            album,
            pending,
            missing,
            cover,
        });
    }
    active_session(&scope)?;
    Ok(result)
}
