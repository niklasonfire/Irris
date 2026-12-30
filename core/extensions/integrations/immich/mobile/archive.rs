use super::{
    Asset, Connection, STORAGE, active_session, connection, edits, is_asset_id, request_error,
    save,
    timeline::{self, Page, Photo, scan},
};
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;
use tauri::AppHandle;

type Result<T> = std::result::Result<T, &'static str>;

pub(super) fn status(online: &Connection, id: &str, asset: &Asset) -> Result<bool> {
    if asset.id != id || asset.kind != "IMAGE" {
        return Err("changed");
    }
    if asset.owner_id != online.user_id.as_ref() {
        return Err("not-owned");
    }
    match asset.visibility.as_deref() {
        Some("archive") => Ok(true),
        Some("timeline") => Ok(false),
        _ => Err("changed"),
    }
}

fn action_error(error: String) -> &'static str {
    let unreachable = error.starts_with("Immich is not reachable");
    match request_error(error) {
        "offline" if !unreachable => "changed",
        reason => reason,
    }
}

fn current(scope: &str, online: &Connection) -> Result<()> {
    if active_session(scope)?.is_some_and(|session| Arc::ptr_eq(&session, &online.client)) {
        Ok(())
    } else {
        Err("offline")
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Collection {
    Archive,
    Trash,
}

impl Collection {
    fn name(self) -> &'static str {
        match self {
            Self::Archive => "archive",
            Self::Trash => "trash",
        }
    }
}

fn remember(
    app: &AppHandle,
    scope: &str,
    collection: Option<Collection>,
    photos: &[Photo],
) -> Result<()> {
    let mut db = timeline::index(app)?;
    let tx = db.transaction().map_err(|_| STORAGE)?;
    for photo in photos {
        if let Some(collection) = collection {
            tx.execute(
                "DELETE FROM timeline WHERE scope=? AND id=?",
                params![scope, photo.id],
            )
            .map_err(|_| STORAGE)?;
            // A cached stack must not turn a remaining member back into its hidden cover.
            tx.execute(
                "DELETE FROM mobile_stacks WHERE scope=? AND cover=?",
                params![scope, photo.id],
            )
            .map_err(|_| STORAGE)?;
            tx.execute(
                "INSERT OR REPLACE INTO mobile_hidden(scope,id,collection,taken,photo)
                 VALUES (?,?,?,?,?)",
                params![
                    scope,
                    photo.id,
                    collection.name(),
                    photo.file_created_at.as_deref().unwrap_or_default(),
                    serde_json::to_string(photo).map_err(|_| STORAGE)?
                ],
            )
            .map_err(|_| STORAGE)?;
        } else {
            tx.execute(
                "DELETE FROM mobile_hidden WHERE scope=? AND id=?",
                params![scope, photo.id],
            )
            .map_err(|_| STORAGE)?;
        }
    }
    if collection.is_none() {
        scan::store(&tx, scope, photos)?;
    }
    tx.commit().map_err(|_| STORAGE)
}

pub(super) async fn page(
    app: &AppHandle,
    scope: &str,
    collection: Collection,
    page: u32,
) -> Result<Page> {
    let Some(online) = connection(scope)? else {
        return scan::cached_photos(
            &timeline::index(app)?,
            scope,
            Some(collection.name()),
            page,
            1,
            "SELECT photo FROM mobile_hidden WHERE scope=? AND collection=?
             ORDER BY taken DESC, id DESC LIMIT ? OFFSET ?",
        );
    };
    let mut query = match collection {
        Collection::Trash => {
            json!({"type": "IMAGE", "order": "desc", "withDeleted": true, "trashedAfter": "1970-01-01T00:00:00.000Z"})
        }
        Collection::Archive => json!({"type": "IMAGE", "order": "desc", "visibility": "archive"}),
    };
    query["withExif"] = json!(true);
    let (assets, more) = online
        .client
        .search_page(&query, page, scan::PAGE_SIZE)
        .await
        .map_err(request_error)?;
    let items = assets
        .into_iter()
        .filter(|asset| {
            let Ok(archived) = status(&online, &asset.id, asset) else {
                return false;
            };
            match collection {
                Collection::Archive => archived && !asset.is_trashed,
                Collection::Trash => asset.is_trashed,
            }
        })
        .map(|asset| online.photo(asset))
        .collect::<Vec<_>>();
    current(scope, &online)?;
    remember(app, scope, Some(collection), &items)?;
    Ok(Page { items, more })
}

#[tauri::command]
pub async fn mobile_immich_archive(
    app_handle: AppHandle,
    scope: String,
    asset_id: String,
    archived: Option<bool>,
) -> Result<bool> {
    if !is_asset_id(&asset_id) {
        return Err("changed");
    }
    let online = connection(&scope)?.ok_or("offline")?;
    let mut asset = online.client.asset(&asset_id).await.map_err(action_error)?;
    let mut value = status(&online, &asset_id, &asset)?;
    if asset.is_trashed {
        return Err("changed");
    }
    let Some(desired) = archived else {
        return Ok(value);
    };
    if value != desired {
        current(&scope, &online)?;
        let visibility = if desired { "archive" } else { "timeline" };
        asset = online
            .client
            .update_asset(
                &asset_id,
                json!({"visibility": visibility}),
                online.patch_assets,
            )
            .await
            .map_err(action_error)?;
        value = status(&online, &asset_id, &asset)?;
        if asset.is_trashed || value != desired {
            return Err("changed");
        }
    }
    let _guard = timeline::SCAN.lock().await;
    current(&scope, &online)?;
    remember(
        &app_handle,
        &scope,
        value.then_some(Collection::Archive),
        &[online.photo(asset)],
    )?;
    Ok(value)
}

#[tauri::command]
pub async fn mobile_immich_trash(
    app_handle: AppHandle,
    scope: String,
    asset_id: String,
    restore: bool,
) -> Result<bool> {
    if !is_asset_id(&asset_id) {
        return Err("changed");
    }
    let online = connection(&scope)?.ok_or("offline")?;
    let client = &online.client;
    let original = edits::lookup(&app_handle, &scope, &asset_id)?;
    let _guard = if let Some(original) = original.as_ref().filter(|_| !restore) {
        let lock = original.lock().await;
        if original.check_conflict().is_err()
            || original.dirty()?
            || save::queued(&app_handle, &scope, original)? > 0
        {
            return Err("pending");
        }
        Some(lock)
    } else {
        None
    };
    let asset = client.asset(&asset_id).await.map_err(action_error)?;
    let archived = status(&online, &asset_id, &asset)?;
    if asset.is_trashed != restore {
        return Err("changed");
    }
    let destination = if restore {
        current(&scope, &online)?;
        if !client
            .restore_photo(&asset_id)
            .await
            .map_err(action_error)?
        {
            return Err("changed");
        }
        archived.then_some(Collection::Archive)
    } else {
        // Immich may purge even a soft deletion immediately when trash is disabled.
        let enabled = client
            .trash_enabled()
            .await
            .map_err(|error| match action_error(error) {
                "changed" => "unsupported",
                reason => reason,
            })?;
        if !enabled {
            return Err("unsupported");
        }
        current(&scope, &online)?;
        // This client always sends force=false. Never expand a stack or accept a list here.
        client
            .trash(std::slice::from_ref(&asset_id))
            .await
            .map_err(action_error)?;
        Some(Collection::Trash)
    };
    let _scan = timeline::SCAN.lock().await;
    current(&scope, &online)?;
    remember(&app_handle, &scope, destination, &[online.photo(asset)])?;
    Ok(archived)
}
