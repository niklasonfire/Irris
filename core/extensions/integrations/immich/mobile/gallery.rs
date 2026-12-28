use super::{
    super::{client::Stack, files},
    Asset, STORAGE, timeline,
};
use crate::{
    decode::formats::is_supported_image_file, platform::android::get_android_internal_library_root,
};
use rusqlite::{Connection, params};
use std::{
    collections::HashMap,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
};
use tauri::AppHandle;

pub(super) fn checksum(asset: &Asset) -> Option<String> {
    files::decode_sha1_checksum(asset.checksum.as_deref()?).map(hex::encode)
}

pub(super) fn stack_checksums(stack: &Stack) -> Vec<String> {
    stack
        .assets
        .iter()
        .filter(|asset| !asset.is_trashed && asset.kind == "IMAGE")
        .filter_map(checksum)
        .collect()
}

pub(crate) fn library_file(path: &str) -> Result<PathBuf, &'static str> {
    let root = get_android_internal_library_root()
        .map_err(|_| STORAGE)?
        .canonicalize()
        .map_err(|_| STORAGE)?;
    let source = Path::new(path).canonicalize().map_err(|_| STORAGE)?;
    if !source.starts_with(root) || !is_supported_image_file(&source) || !source.is_file() {
        return Err("invalid");
    }
    Ok(source)
}

fn stamp(file: &Path) -> Option<String> {
    let m = file.metadata().ok()?;
    Some(format!(
        "{}:{}:{}:{}:{}:{}",
        m.ino(),
        m.len(),
        m.mtime(),
        m.mtime_nsec(),
        m.ctime(),
        m.ctime_nsec()
    ))
}

fn local_checksum(db: &Connection, path: &str) -> Option<String> {
    let file = library_file(path).ok()?;
    let version = stamp(&file)?;
    if let Ok(value) = db.query_row(
        "SELECT checksum FROM gallery_files WHERE path=? AND version=?",
        params![path, version],
        |row| row.get::<_, String>(0),
    ) {
        return Some(value);
    }
    let digest = hex::encode(files::sha1_file(&file).ok()?);
    if stamp(&file)? != version {
        return None;
    }
    let _ = db.execute(
        "INSERT OR REPLACE INTO gallery_files(path,version,checksum) VALUES(?,?,?)",
        params![path, version, digest],
    );
    Some(digest)
}

#[tauri::command]
pub async fn mobile_gallery_checksums(
    app_handle: AppHandle,
    paths: Vec<String>,
) -> Result<HashMap<String, String>, &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        let db = timeline::index(&app_handle)?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS gallery_files (
                path TEXT PRIMARY KEY, version TEXT NOT NULL, checksum TEXT NOT NULL
            )",
        )
        .map_err(|_| STORAGE)?;
        Ok(paths
            .into_iter()
            .filter_map(|path| local_checksum(&db, &path).map(|hash| (path, hash)))
            .collect())
    })
    .await
    .map_err(|_| STORAGE)?
}

// Restrict the lookup to the active account and return only previously seen matches.
// Local file fingerprints are never sent to Immich while browsing.
#[tauri::command]
pub async fn mobile_gallery_matches(
    app_handle: AppHandle,
    scope: String,
    checksums: Vec<String>,
) -> Result<Vec<String>, &'static str> {
    if super::active_session(&scope)?.is_some() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let db = timeline::index(&app_handle)?;
        let hashes = serde_json::to_string(&checksums).map_err(|_| STORAGE)?;
        let mut query = db
            .prepare(
                "SELECT DISTINCT json_extract(photo, '$.checksum') AS hash
             FROM timeline WHERE scope=? AND hash IN (SELECT value FROM json_each(?))",
            )
            .map_err(|_| STORAGE)?;
        let matches = query
            .query_map(params![scope, hashes], |row| row.get::<_, String>(0))
            .map_err(|_| STORAGE)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| STORAGE)?;
        if super::active_session(&scope)?.is_some() {
            return Ok(Vec::new());
        }
        Ok(matches)
    })
    .await
    .map_err(|_| STORAGE)?
}
