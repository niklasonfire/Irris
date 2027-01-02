use super::{
    Asset, Connection, STORAGE, action_error, connection, edits, is_asset_id, request_error, save,
    timeline::{self, Page, Photo, scan},
};
use serde::Deserialize;
use serde_json::json;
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
    online: &Connection,
    collection: Option<Collection>,
    photos: &[Photo],
) -> Result<()> {
    let mut db = timeline::index(app)?;
    let tx = db.transaction().map_err(|_| STORAGE)?;
    timeline::catalog::record_location(
        &tx,
        scope,
        &online.session_id,
        &online.user_id,
        collection.map(Collection::name).unwrap_or("timeline"),
        photos,
    )?;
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
    online.ensure_current(scope)?;
    remember(app, scope, &online, Some(collection), &items)?;
    Ok(Page { items, more })
}

#[tauri::command]
pub async fn mobile_immich_archive(
    app_handle: AppHandle,
    scope: String,
    asset_id: String,
    archived: Option<bool>,
    checksum: Option<String>,
) -> Result<bool> {
    if !is_asset_id(&asset_id) {
        return Err("changed");
    }
    let online = connection(&scope)?.ok_or("offline")?;
    let mut asset = online.client.asset(&asset_id).await.map_err(action_error)?;
    let mut value = status(&online, &asset_id, &asset)?;
    if asset.is_trashed || (checksum.is_some() && super::gallery::checksum(&asset) != checksum) {
        return Err("changed");
    }
    // A replay can find an already-archived photo after a lost response.
    // Reconcile the local projections even when no server write is needed.
    let desired = archived.unwrap_or(value);
    if value != desired {
        online.ensure_current(&scope)?;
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
    online.ensure_current(&scope)?;
    remember(
        &app_handle,
        &scope,
        &online,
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
    checksum: Option<String>,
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
    if asset.is_trashed != restore
        || (checksum.is_some() && super::gallery::checksum(&asset) != checksum)
    {
        return Err("changed");
    }
    let destination = if restore {
        online.ensure_current(&scope)?;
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
        online.ensure_current(&scope)?;
        // This client always sends force=false. Never expand a stack or accept a list here.
        client
            .trash(std::slice::from_ref(&asset_id))
            .await
            .map_err(action_error)?;
        Some(Collection::Trash)
    };
    let _scan = timeline::SCAN.lock().await;
    online.ensure_current(&scope)?;
    remember(
        &app_handle,
        &scope,
        &online,
        destination,
        &[online.photo(asset)],
    )?;
    Ok(archived)
}
