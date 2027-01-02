use super::{
    super::client::Album, STORAGE, action_error, active_session, connection, is_asset_id,
    request_error, timeline,
};
use reqwest::Method;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

#[derive(Deserialize)]
struct UserId {
    id: String,
}

#[derive(Deserialize)]
struct AlbumUser {
    user: UserId,
    role: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerAlbum {
    #[serde(flatten)]
    album: Album,
    owner_id: Option<String>,
    #[serde(default)]
    album_users: Vec<AlbumUser>,
}

impl ServerAlbum {
    fn editable_by(&self, user: &str) -> bool {
        self.owner_id.as_deref() == Some(user)
            || self.album_users.iter().any(|entry| {
                entry.user.id == user && matches!(entry.role.as_str(), "owner" | "editor")
            })
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct MobileAlbum {
    #[serde(flatten)]
    album: Album,
    editable: bool,
}

// An empty asset key holds the catalog. For a photo, distinguish a known
// empty list from a photo whose membership has never been checked.
fn cached(
    db: &Connection,
    scope: &str,
    asset: &str,
) -> Result<Option<Vec<MobileAlbum>>, &'static str> {
    let row: Option<String> = db
        .query_row(
            "SELECT albums FROM mobile_album_lists WHERE scope=? AND asset=?",
            params![scope, asset],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| STORAGE)?;
    row.map(|data| serde_json::from_str(&data).map_err(|_| STORAGE))
        .transpose()
}

fn remember(
    db: &Connection,
    scope: &str,
    asset: &str,
    albums: &[MobileAlbum],
) -> Result<(), &'static str> {
    db.execute(
        "INSERT OR REPLACE INTO mobile_album_lists(scope,asset,albums) VALUES (?,?,?)",
        params![
            scope,
            asset,
            serde_json::to_string(albums).map_err(|_| STORAGE)?
        ],
    )
    .map_err(|_| STORAGE)?;
    Ok(())
}

#[tauri::command]
pub async fn mobile_immich_albums(
    app_handle: AppHandle,
    scope: String,
    asset_id: Option<String>,
    offline: Option<bool>,
) -> Result<Vec<MobileAlbum>, &'static str> {
    if asset_id.as_deref().is_some_and(|id| !is_asset_id(id)) {
        return Err("invalid");
    }
    let online = connection(&scope)?;
    let asset = asset_id.as_deref().unwrap_or_default();
    if offline == Some(true) {
        let db = timeline::index(&app_handle)?;
        if let Some(albums) = cached(&db, &scope, asset)? {
            return Ok(albums);
        }
        // Pinning the album establishes membership even for photos that have
        // never been opened. Only trust roles from this account's catalog.
        let mut albums = cached(&db, &scope, "")?.ok_or("offline")?;
        let mut stmt = db.prepare(
            "SELECT album FROM visible_album_members WHERE scope=? AND json_extract(photo, '$.id')=?"
        ).map_err(|_| STORAGE)?;
        let known = stmt
            .query_map(params![scope, asset], |row| row.get::<_, String>(0))
            .map_err(|_| STORAGE)?
            .collect::<rusqlite::Result<std::collections::HashSet<_>>>()
            .map_err(|_| STORAGE)?;
        albums.retain(|entry| known.contains(&entry.album.id));
        return if albums.is_empty() {
            Err("offline")
        } else {
            Ok(albums)
        };
    }
    let online = online.ok_or("offline")?;
    let request = match &asset_id {
        Some(id) => online
            .client
            .request(Method::GET, &format!("/albums?assetId={id}")),
        None => online.client.request(Method::GET, "/albums"),
    };
    let albums: Vec<ServerAlbum> = online
        .client
        .json(request, "albums")
        .await
        .map_err(request_error)?;
    active_session(&scope)?;
    let mut albums = albums
        .into_iter()
        .map(|item| {
            let editable = item.editable_by(&online.user_id);
            MobileAlbum {
                album: item.album,
                editable,
            }
        })
        .collect::<Vec<_>>();
    albums.sort_by_cached_key(|item| item.album.album_name.to_lowercase());
    remember(&timeline::index(&app_handle)?, &scope, asset, &albums)?;
    Ok(albums)
}

#[derive(Deserialize)]
struct Change {
    id: String,
    success: bool,
    error: Option<String>,
}

#[tauri::command]
pub async fn mobile_immich_membership(
    app_handle: AppHandle,
    scope: String,
    album_id: String,
    asset_id: String,
    member: Option<bool>,
    checksum: Option<String>,
) -> Result<bool, &'static str> {
    if !is_asset_id(&album_id) || !is_asset_id(&asset_id) {
        return Err("invalid");
    }
    let online = connection(&scope)?.ok_or("offline")?;
    let client = &online.client;
    let asset = client.asset(&asset_id).await.map_err(action_error)?;
    online.check_asset(&asset_id, &asset)?;
    if checksum.is_some() && super::gallery::checksum(&asset) != checksum {
        return Err("changed");
    }
    online.ensure_current(&scope)?;
    // Read the current memberships rather than trusting a cached picker row.
    // The target album may not appear in the list yet when adding an asset.
    let memberships: Vec<ServerAlbum> = client
        .json(
            client.request(Method::GET, &format!("/albums?assetId={asset_id}")),
            "photo albums",
        )
        .await
        .map_err(action_error)?;
    let found = memberships
        .into_iter()
        .find(|item| item.album.id == album_id);
    let current = found.is_some();
    let destination = if let Some(item) = found {
        item
    } else {
        online.ensure_current(&scope)?;
        let albums: Vec<ServerAlbum> = client
            .json(
                client.request(Method::GET, &format!("/albums?id={album_id}")),
                "album permissions",
            )
            .await
            .map_err(action_error)?;
        albums
            .into_iter()
            .find(|item| item.album.id == album_id)
            .ok_or("changed")?
    };
    if !destination.editable_by(&online.user_id) {
        return Err("forbidden");
    }
    online.ensure_current(&scope)?;
    // Reads and already-applied changes repair local membership and pin
    // projections too. They never issue a mutating HTTP request.
    let member = member.unwrap_or(current);
    let mut db = timeline::index(&app_handle)?;
    let pinned = member
        && db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM offline_albums WHERE scope=? AND id=?)",
                params![scope, album_id],
                |row| row.get::<_, bool>(0),
            )
            .map_err(|_| STORAGE)?;
    let photo = if pinned {
        Some(serde_json::to_string(&online.photo(asset)).map_err(|_| STORAGE)?)
    } else {
        None
    };
    if current != member {
        online.ensure_current(&scope)?;
        let method = if member { Method::PUT } else { Method::DELETE };
        let request = client
            .request(method, &format!("/albums/{album_id}/assets"))
            .json(&serde_json::json!({ "ids": [asset_id] }));
        let results: Vec<Change> = client
            .json(request, "album membership")
            .await
            .map_err(action_error)?;
        online.ensure_current(&scope)?;
        let change = results
            .iter()
            .find(|item| item.id == asset_id)
            .ok_or("changed")?;
        match (member, change.success, change.error.as_deref()) {
            (_, true, _) | (true, _, Some("duplicate")) => {}
            (_, _, Some("no_permission")) => return Err("forbidden"),
            _ => return Err("changed"),
        }
    }

    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| STORAGE)?;
    if let Some(mut albums) = cached(&tx, &scope, &asset_id)? {
        albums.retain(|entry| entry.album.id != album_id);
        if member {
            albums.push(MobileAlbum {
                album: destination.album,
                editable: true,
            });
        }
        remember(&tx, &scope, &asset_id, &albums)?;
    }

    if let Some(photo) = photo {
        // A newly assigned photo needs downloading. Existing downloads and
        // their chosen stack sources are left untouched on an idempotent retry.
        tx.execute(
            "INSERT INTO offline_album_members(scope,album,position,photo,source)
             SELECT ?1,?2,COALESCE((SELECT max(position)+1 FROM offline_album_members
                 WHERE scope=?1 AND album=?2),0),?3,NULL
             WHERE EXISTS(SELECT 1 FROM offline_albums WHERE scope=?1 AND id=?2)
             AND NOT EXISTS(SELECT 1 FROM offline_album_members
                 WHERE scope=?1 AND album=?2 AND json_extract(photo,'$.id')=?4)",
            params![scope, album_id, photo, asset_id],
        )
        .map_err(|_| STORAGE)?;
    } else if !member {
        tx.execute(
            "DELETE FROM offline_album_members WHERE scope=? AND album=? AND json_extract(photo,'$.id')=?",
            params![scope, album_id, asset_id],
        ).map_err(|_| STORAGE)?;
        // Drop only this album's pin, preserving individual pins and other albums.
        tx.execute(
            "DELETE FROM offline_photos WHERE scope=? AND owner=? AND cover=?",
            params![scope, album_id, asset_id],
        )
        .map_err(|_| STORAGE)?;
    }
    tx.commit().map_err(|_| STORAGE)?;
    Ok(member)
}

#[tauri::command]
pub async fn mobile_immich_create_album(
    app_handle: AppHandle,
    scope: String,
    name: String,
) -> Result<MobileAlbum, &'static str> {
    let name = name.trim();
    if name.is_empty() {
        return Err("invalid");
    }
    let client = active_session(&scope)?.ok_or("offline")?;
    // The create response does not report failures for individual assets.
    // Assign each asset through the same command as for existing albums.
    let album = client.create_album(name).await.map_err(action_error)?;
    active_session(&scope)?;
    if !is_asset_id(&album.id) {
        return Err("changed");
    }
    let created = MobileAlbum {
        album,
        editable: true,
    };
    let db = timeline::index(&app_handle)?;
    let mut albums = cached(&db, &scope, "")?.unwrap_or_default();
    albums.push(created.clone());
    remember(&db, &scope, "", &albums)?;
    Ok(created)
}
