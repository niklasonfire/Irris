use super::super::client::People;
use super::{STORAGE, active_session, connection, request_error, save::Saved};
use chrono::{Months, NaiveDate};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::json;
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

pub(super) mod catalog;
pub(super) mod scan;
use scan::PAGE_SIZE;
pub use scan::{Page, Photo};

pub(super) fn index(app: &AppHandle) -> Result<Connection, &'static str> {
    let dir = app.path().app_data_dir().map_err(|_| STORAGE)?;
    let db = Connection::open(dir.join("mobile-immich.sqlite")).map_err(|_| STORAGE)?;
    scan::initialize(&db)?;
    Ok(db)
}

pub(super) fn cached_stacks(app: &AppHandle, scope: &str) -> Result<Vec<Saved>, &'static str> {
    let db = index(app)?;
    let mut statement = db
        .prepare("SELECT stack FROM mobile_stacks WHERE scope=?")
        .map_err(|_| STORAGE)?;
    statement
        .query_map([scope], |row| row.get::<_, String>(0))
        .map_err(|_| STORAGE)?
        .map(|row| serde_json::from_str(&row.map_err(|_| STORAGE)?).map_err(|_| STORAGE))
        .collect()
}

fn store_stacks(db: &Connection, scope: &str, stacks: &[Saved]) -> Result<(), &'static str> {
    let mut insert = db
        .prepare("INSERT OR REPLACE INTO mobile_stacks(scope,cover,stack) VALUES (?,?,?)")
        .map_err(|_| STORAGE)?;
    for stack in stacks {
        insert
            .execute(params![
                scope,
                stack.cover.id,
                serde_json::to_string(stack).map_err(|_| STORAGE)?
            ])
            .map_err(|_| STORAGE)?;
    }
    Ok(())
}

pub(super) fn replace_stacks(
    app: &AppHandle,
    scope: &str,
    stacks: &[Saved],
) -> Result<(), &'static str> {
    let mut db = index(app)?;
    let tx = db.transaction().map_err(|_| STORAGE)?;
    tx.execute("DELETE FROM mobile_stacks WHERE scope=?", [scope])
        .map_err(|_| STORAGE)?;
    store_stacks(&tx, scope, stacks)?;
    tx.commit().map_err(|_| STORAGE)
}

pub(super) fn remember(
    app: &AppHandle,
    scope: &str,
    items: &[Photo],
    saved: Option<&Saved>,
) -> Result<(), &'static str> {
    let mut db = index(app)?;
    let tx = db.transaction().map_err(|_| STORAGE)?;
    if let Some(saved) = saved {
        for id in &saved.members {
            tx.execute(
                "DELETE FROM timeline WHERE scope=? AND id=?",
                params![scope, id],
            )
            .map_err(|_| STORAGE)?;
            tx.execute(
                "DELETE FROM mobile_stacks WHERE scope=? AND cover=?",
                params![scope, id],
            )
            .map_err(|_| STORAGE)?;
        }
        store_stacks(&tx, scope, std::slice::from_ref(saved))?;
    }
    scan::store(&tx, scope, items)?;
    tx.commit().map_err(|_| STORAGE)
}

pub(super) fn cached_page(
    app: &AppHandle,
    scope: &str,
    before: Option<&str>,
    page: u32,
) -> Result<Page, &'static str> {
    scan::read(&index(app)?, scope, before, page, 1)
}

pub(super) static SCAN: Mutex<()> = Mutex::const_new(());

#[tauri::command]
pub async fn mobile_immich_catalog(
    app_handle: AppHandle,
    scope: String,
) -> Result<catalog::Progress, &'static str> {
    let id = super::session_id(&scope)?;
    catalog::progress(&index(&app_handle)?, &scope, &id)
}

static STREAM: Mutex<()> = Mutex::const_new(());

async fn sync_response(
    online: &super::Connection,
    path: &str,
    body: serde_json::Value,
) -> Result<reqwest::Response, &'static str> {
    let reply = online
        .client
        .request(reqwest::Method::POST, path)
        .json(&body)
        .send()
        .await
        .map_err(|_| "offline")?;
    if reply.status() == reqwest::StatusCode::UNAUTHORIZED {
        super::expire_session(&online.client).await;
        return Err("unauthorized");
    }
    if !reply.status().is_success() {
        return Err(if reply.status().is_client_error() {
            "version"
        } else {
            "offline"
        });
    }
    Ok(reply)
}

async fn commit_events(
    app: &AppHandle,
    scope: &str,
    online: &super::Connection,
    batch: &[serde_json::Value],
) -> Result<(), &'static str> {
    use tauri::Emitter;
    let acks = {
        let _guard = SCAN.lock().await;
        online.ensure_current(scope)?;
        catalog::apply_batch(
            &mut index(app)?,
            scope,
            &online.session_id,
            &online.user_id,
            batch,
        )?
    };
    let _ = app.emit("immich-catalog", &online.session_id);
    online.ensure_current(scope)?;
    sync_response(online, "/sync/ack", json!({ "acks":acks })).await?;
    Ok(())
}

#[tauri::command]
pub async fn mobile_immich_scan(
    app_handle: AppHandle,
    scope: String,
) -> Result<bool, &'static str> {
    let _stream = STREAM.lock().await;
    let online = connection(&scope)?.ok_or("offline")?;
    #[derive(Deserialize)]
    struct Checkpoint {
        ack: String,
    }
    let remote: Vec<Checkpoint> = online
        .client
        .json(
            online.client.request(reqwest::Method::GET, "/sync/ack"),
            "sync checkpoints",
        )
        .await
        .map_err(request_error)?;
    online.ensure_current(&scope)?;
    let local = catalog::checkpoints(&index(&app_handle)?, &scope, &online.session_id)?;
    // If remote progress is ahead, local storage may have been cleared. A
    // missing or older acknowledgement can safely be replayed via the stream.
    let gap = remote.iter().any(|checkpoint| {
        let kind = checkpoint.ack.split('|').next().unwrap_or_default();
        !kind.contains("Backfill") && local.get(kind).is_none_or(|ack| ack < &checkpoint.ack)
    });
    if gap {
        let mut db = index(&app_handle)?;
        let tx = db.transaction().map_err(|_| STORAGE)?;
        catalog::reset(&tx, &scope)?;
        tx.commit().map_err(|_| STORAGE)?;
    }
    let mut response = sync_response(
        &online,
        "/sync/stream",
        json!({"reset":gap,"types":["PartnersV1","AssetsV2","AssetExifsV1","PartnerAssetsV2","StacksV1",
            "PartnerStacksV1","AlbumsV3","AlbumAssetsV2","AlbumToAssetsV1","AssetEditsV1"]}),
    )
    .await?;
    // Bound serialized input as well as row count. A single oversized
    // metadata record must never multiply into a 256-record allocation.
    const MAX_BYTES: usize = 4 * 1024 * 1024;
    let mut batch_bytes = 0;
    let mut pending = Vec::new();
    let mut batch = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "offline")? {
        online.ensure_current(&scope)?;
        for part in chunk.split_inclusive(|c| *c == b'\n') {
            if pending.len() + part.len() > MAX_BYTES {
                return Err("invalid");
            }
            pending.extend_from_slice(part);
            if !pending.ends_with(b"\n") {
                continue;
            }
            if batch_bytes + pending.len() > MAX_BYTES {
                commit_events(&app_handle, &scope, &online, &batch).await?;
                batch.clear();
                batch_bytes = 0;
            }
            batch_bytes += pending.len();
            let mut event: serde_json::Value =
                serde_json::from_slice(&pending).map_err(|_| "invalid")?;
            pending.clear();
            if let Some(hash) = event["data"]["checksum"].as_str() {
                let bytes = super::super::files::decode_sha1_checksum(hash).ok_or("invalid")?;
                event["data"]["checksum"] = json!(hex::encode(bytes));
            }
            let complete = event["type"] == "SyncCompleteV1";
            let reset = event["type"] == "SyncResetV1";
            if reset {
                // A reset invalidates all preceding uncommitted deltas.
                batch.clear();
            }
            batch.push(event);
            if batch.len() >= 256 || complete || reset {
                commit_events(&app_handle, &scope, &online, &batch).await?;
                batch.clear();
                batch_bytes = 0;
            }
            if complete || reset {
                return Ok(reset);
            }
        }
    }
    // A disconnected stream is never evidence that every copy was seen.
    if !batch.is_empty() {
        commit_events(&app_handle, &scope, &online, &batch).await?;
    }
    Err("offline")
}

async fn search_photos(
    online: &super::Connection,
    mut query: serde_json::Value,
    page: u32,
) -> Result<Page, String> {
    query["withExif"] = json!(true);
    let (assets, more) = online.client.search_page(&query, page, PAGE_SIZE).await?;
    let items = assets
        .into_iter()
        .filter(|item| !item.is_trashed && item.kind == "IMAGE")
        .map(|asset| online.photo(asset))
        .collect::<Vec<_>>();
    Ok(Page { items, more })
}

#[derive(Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum Search {
    Person(String),
    City(String),
    Smart(String),
}

fn search_error(error: String) -> &'static str {
    let rejected = error.contains(" (HTTP ");
    match request_error(error) {
        "offline" if rejected => "unavailable",
        reason => reason,
    }
}

#[tauri::command]
pub async fn mobile_immich_people(scope: String, page: u32) -> Result<People, &'static str> {
    let client = active_session(&scope)?.ok_or("offline")?;
    let result = client.people(page, PAGE_SIZE).await.map_err(search_error)?;
    active_session(&scope)?;
    Ok(result)
}

#[tauri::command]
pub async fn mobile_immich_cities(scope: String) -> Result<Vec<String>, &'static str> {
    let client = active_session(&scope)?.ok_or("offline")?;
    let result = client.cities().await.map_err(search_error)?;
    active_session(&scope)?;
    Ok(result)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LibraryCollection {
    Favorites,
    Offline,
    #[serde(untagged)]
    Hidden(super::archive::Collection),
}

// A search can span several requests. Serialize only publication, so it
// cannot overwrite a more recent search or a confirmed favorite mutation.
static FAVORITE_REVISION: Mutex<u64> = Mutex::const_new(0);

pub(super) async fn favorite_changed(
    app: &AppHandle,
    scope: &str,
    photo: Photo,
) -> Result<(), &'static str> {
    let mut revision = FAVORITE_REVISION.lock().await;
    active_session(scope)?;
    *revision += 1;
    scan::update_favorites(&index(app)?, scope, &[photo])
}

async fn favorites(
    app: &AppHandle,
    scope: &str,
    offline: bool,
) -> Result<Vec<Photo>, &'static str> {
    let Some(online) = connection(scope)?.filter(|_| !offline) else {
        return scan::favorites(&index(app)?, scope);
    };
    let revision = {
        let mut current = FAVORITE_REVISION.lock().await;
        *current += 1;
        *current
    };
    let mut items = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for visibility in ["timeline", "archive"] {
        let query = json!({"type":"IMAGE", "isFavorite":true, "visibility":visibility, "withExif":true, "order":"desc"});
        for page in 1.. {
            let (assets, more) = online
                .client
                .search_page(&query, page, PAGE_SIZE)
                .await
                .map_err(request_error)?;
            online.ensure_current(scope)?;
            let previous = seen.len();
            for asset in assets {
                if seen.insert(asset.id.clone())
                    && asset.is_favorite == Some(true)
                    && online.check_asset(&asset.id, &asset).is_ok()
                {
                    items.push(online.photo(asset));
                }
            }
            if !more {
                break;
            }
            if seen.len() == previous {
                return Err("changed");
            }
        }
    }
    let current = FAVORITE_REVISION.lock().await;
    if revision == *current {
        scan::replace_favorites(&mut index(app)?, scope, &items)?;
    }
    Ok(items)
}

#[tauri::command]
pub async fn mobile_immich_page(
    app_handle: AppHandle,
    scope: String,
    month: Option<String>,
    album_id: Option<String>,
    search: Option<Search>,
    collection: Option<LibraryCollection>,
    offline: Option<bool>,
    page: u32,
    pages: Option<u32>,
) -> Result<Page, &'static str> {
    if page == 0 {
        return Err("invalid");
    }
    if let Some(collection) = collection {
        let items = match collection {
            LibraryCollection::Hidden(view) => {
                return super::archive::page(&app_handle, &scope, view, page).await;
            }
            LibraryCollection::Favorites => {
                favorites(&app_handle, &scope, offline.unwrap_or(false)).await?
            }
            LibraryCollection::Offline => {
                super::offline::pinned_photos(&app_handle, &scope).await?
            }
        };
        active_session(&scope)?;
        return Ok(Page { items, more: false });
    }
    if let Some(search) = search {
        let online = connection(&scope)?.ok_or("offline")?;
        let query = match search {
            Search::Person(id) => json!({"type":"IMAGE","personIds":[id],"order":"desc"}),
            Search::City(city) => json!({"type":"IMAGE","city":city,"order":"desc"}),
            Search::Smart(query) => json!({"type":"IMAGE","query":query}),
        };
        let result = search_photos(&online, query, page)
            .await
            .map_err(search_error);
        active_session(&scope)?;
        return result;
    }
    let before = month
        .map(|month| {
            let first = NaiveDate::parse_from_str(&format!("{month}-01"), "%Y-%m-%d")
                .map_err(|_| "invalid")?;
            let next = first.checked_add_months(Months::new(1)).ok_or("invalid")?;
            Ok::<_, &'static str>(format!("{next}T00:00:00.000Z"))
        })
        .transpose()?;
    let result = match (connection(&scope)?, album_id) {
        (online, Some(album)) => {
            let cached = || {
                scan::cached_photos(
                    &index(&app_handle)?,
                    &scope,
                    Some(&album),
                    page,
                    1,
                    "SELECT photo FROM visible_album_members WHERE scope=? AND album=? ORDER BY position LIMIT ? OFFSET ?",
                )
            };
            if let Some(online) = online {
                let query = json!({"type": "IMAGE", "order": "desc", "albumIds": [album]});
                search_photos(&online, query, page)
                    .await
                    .map_err(request_error)
                    .or_else(|reason| {
                        let local = cached()?;
                        if local.items.is_empty() {
                            Err(reason)
                        } else {
                            Ok(local)
                        }
                    })
            } else {
                cached()
            }
        }
        (_, None) => scan::read(
            &index(&app_handle)?,
            &scope,
            before.as_deref(),
            page,
            pages.unwrap_or(1),
        ),
    };
    active_session(&scope)?;
    result
}

#[tauri::command]
pub async fn mobile_immich_months(
    app_handle: AppHandle,
    scope: String,
) -> Result<Vec<String>, &'static str> {
    active_session(&scope)?;
    let mut months: Vec<String> = {
        let db = index(&app_handle)?;
        let mut statement = db
            .prepare("SELECT DISTINCT substr(taken,1,7) FROM timeline WHERE scope=? AND taken!=''")
            .map_err(|_| STORAGE)?;
        statement
            .query_map([&scope], |row| row.get(0))
            .map_err(|_| STORAGE)?
            .collect::<Result<_, _>>()
            .map_err(|_| STORAGE)?
    };
    active_session(&scope)?;
    months.retain(|month| NaiveDate::parse_from_str(&format!("{month}-01"), "%Y-%m-%d").is_ok());
    months.sort_unstable_by(|a, b| b.cmp(a));
    months.dedup();
    Ok(months)
}

// Fingerprints and capture hints are compared locally, including offline.
#[tauri::command]
pub async fn mobile_immich_matches(
    app_handle: AppHandle,
    scope: String,
    checksums: Vec<String>,
    names: Vec<String>,
) -> Result<catalog::Evidence, &'static str> {
    let session = super::session_id(&scope)?;
    tauri::async_runtime::spawn_blocking(move || {
        let user = catalog_user(&scope)?;
        let mut db = index(&app_handle)?;
        let tx = db.transaction().map_err(|_| STORAGE)?;
        let evidence = catalog::matches(&tx, &scope, &session, &user, &checksums, &names)?;
        if super::session_id(&scope)? != session {
            return Err("unauthorized");
        }
        Ok(evidence)
    })
    .await
    .map_err(|_| STORAGE)?
}

pub(super) fn catalog_user(scope: &str) -> Result<String, &'static str> {
    Ok(match connection(scope)? {
        Some(client) => client.user_id.to_string(),
        None => {
            super::Credentials::load()?
                .and_then(|c| c.account)
                .filter(|a| a.scope == scope)
                .ok_or("unauthorized")?
                .user_id
        }
    })
}

#[tauri::command]
pub async fn mobile_immich_preference(
    app_handle: AppHandle,
    scope: String,
    checksum: String,
    asset_id: String,
    candidates: Vec<String>,
) -> Result<(), &'static str> {
    let _guard = super::CONNECT.lock().await;
    let user = catalog_user(&scope)?;
    catalog::prefer(
        &mut index(&app_handle)?,
        &scope,
        &user,
        &checksum,
        &asset_id,
        &candidates,
    )
}
