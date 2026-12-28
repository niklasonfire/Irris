use super::super::client::{Album, People};
use super::{ImmichClient, Photo, STORAGE, active_session, request_error, save::Saved};
use chrono::{Months, NaiveDate};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::{Arc, Mutex, Weak};
use tauri::{AppHandle, Manager};

const PAGE_SIZE: u32 = 48;

#[derive(Serialize)]
pub struct Page {
    items: Vec<Photo>,
    more: bool,
}

pub(super) fn index(app: &AppHandle) -> Result<Connection, &'static str> {
    let dir = app.path().app_data_dir().map_err(|_| STORAGE)?;
    let db = Connection::open(dir.join("mobile-immich.sqlite")).map_err(|_| STORAGE)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS timeline (
            scope TEXT NOT NULL, id TEXT NOT NULL, taken TEXT NOT NULL, photo TEXT NOT NULL,
            PRIMARY KEY (scope, id)
        );
        CREATE TABLE IF NOT EXISTS originals (
            scope TEXT NOT NULL, cover TEXT NOT NULL, asset TEXT NOT NULL, filename TEXT NOT NULL,
            PRIMARY KEY (scope, cover)
        );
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
        CREATE TABLE IF NOT EXISTS offline_albums (
            scope TEXT NOT NULL, id TEXT NOT NULL, album TEXT NOT NULL,
            PRIMARY KEY (scope, id)
        );
        CREATE TABLE IF NOT EXISTS offline_album_members (
            scope TEXT NOT NULL, album TEXT NOT NULL, position INTEGER NOT NULL,
            photo TEXT NOT NULL, source TEXT,
            PRIMARY KEY (scope, album, position)
        );
        CREATE TABLE IF NOT EXISTS offline_photos (
            scope TEXT NOT NULL, asset TEXT NOT NULL, owner TEXT NOT NULL, cover TEXT NOT NULL,
            version TEXT NOT NULL, thumbnail BLOB NOT NULL, preview BLOB NOT NULL,
            PRIMARY KEY (scope, asset, owner)
        );
        CREATE INDEX IF NOT EXISTS offline_cover ON offline_photos(scope,cover);
        CREATE INDEX IF NOT EXISTS timeline_date ON timeline(scope, taken DESC, id DESC);",
    )
    .map_err(|_| STORAGE)?;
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
    {
        let mut insert = tx
            .prepare("INSERT OR REPLACE INTO timeline (scope,id,taken,photo) VALUES (?,?,?,?)")
            .map_err(|_| STORAGE)?;
        for photo in items {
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
    tx.commit().map_err(|_| STORAGE)
}

pub(super) fn cached_page(
    app: &AppHandle,
    scope: &str,
    before: Option<&str>,
    page: u32,
) -> Result<Page, &'static str> {
    cached_photos(
        app,
        scope,
        before,
        page,
        "SELECT photo FROM timeline WHERE scope=? AND (?2 IS NULL OR taken < ?2)
         ORDER BY taken DESC,id DESC LIMIT ? OFFSET ?",
    )
}

fn cached_photos(
    app: &AppHandle,
    scope: &str,
    filter: Option<&str>,
    page: u32,
    query: &str,
) -> Result<Page, &'static str> {
    let db = index(app)?;
    let mut statement = db.prepare(query).map_err(|_| STORAGE)?;
    let rows = statement
        .query_map(
            params![
                scope,
                filter,
                PAGE_SIZE + 1,
                i64::from(page - 1) * i64::from(PAGE_SIZE)
            ],
            |row| row.get::<_, String>(0),
        )
        .map_err(|_| STORAGE)?;
    let mut items = Vec::new();
    for row in rows {
        items.push(serde_json::from_str(&row.map_err(|_| STORAGE)?).map_err(|_| STORAGE)?);
    }
    let more = items.len() > PAGE_SIZE as usize;
    items.truncate(PAGE_SIZE as usize);
    Ok(Page { items, more })
}

// Only a contiguous traversal from the first page of the same connection can
// invalidate earlier sightings. Month jumps and partial syncs keep their cache.
struct Scan {
    client: Weak<ImmichClient>,
    next: u32,
    cutoff: i64,
}

static SCAN: Mutex<Option<Scan>> = Mutex::new(None);

fn remember_page(
    app: &AppHandle,
    client: &Arc<ImmichClient>,
    scope: &str,
    page: u32,
    result: &Page,
) -> Result<(), &'static str> {
    let mut scan = SCAN.lock().map_err(|_| STORAGE)?;
    if page == 1 {
        // INSERT OR REPLACE gives refreshed entries new rowids. Concurrent uploads
        // and pins added during traversal are also newer than this boundary.
        let cutoff = index(app)?
            .query_row("SELECT COALESCE(MAX(rowid),0) FROM timeline", [], |row| {
                row.get(0)
            })
            .map_err(|_| STORAGE)?;
        *scan = Some(Scan {
            client: Arc::downgrade(client),
            next: 1,
            cutoff,
        });
    }
    remember(app, scope, &result.items, None)?;
    let Some(current) = scan
        .as_mut()
        .filter(|s| s.next == page && s.client.ptr_eq(&Arc::downgrade(client)))
    else {
        return Ok(());
    };
    if result.more {
        current.next = page.saturating_add(1);
    } else {
        index(app)?
            .execute(
                "DELETE FROM timeline WHERE scope=?1 AND rowid<=?2
             AND NOT EXISTS (SELECT 1 FROM offline_photos WHERE scope=?1 AND cover=timeline.id)
             AND NOT EXISTS (SELECT 1 FROM originals WHERE scope=?1 AND cover=timeline.id)",
                params![scope, current.cutoff],
            )
            .map_err(|_| STORAGE)?;
        *scan = None;
    }
    Ok(())
}

pub(super) async fn fetch_page(
    app: &AppHandle,
    client: &Arc<ImmichClient>,
    scope: &str,
    before: Option<&str>,
    page: u32,
) -> Result<Page, &'static str> {
    let mut query = json!({"type": "IMAGE", "order": "desc", "visibility": "timeline"});
    if let Some(before) = before {
        query["takenBefore"] = json!(before);
    }
    let result = search_photos(client, query, page)
        .await
        .map_err(request_error)?;
    if before.is_none() {
        remember_page(app, client, scope, page, &result)?;
    } else {
        remember(app, scope, &result.items, None)?;
    }
    Ok(result)
}

async fn search_photos(
    client: &ImmichClient,
    query: serde_json::Value,
    page: u32,
) -> Result<Page, String> {
    let (assets, more) = client.search_page(&query, page, PAGE_SIZE).await?;
    let items = assets
        .into_iter()
        .filter(|item| !item.is_trashed && item.kind == "IMAGE")
        .map(Photo::from)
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

#[tauri::command]
pub async fn mobile_immich_page(
    app_handle: AppHandle,
    scope: String,
    month: Option<String>,
    album_id: Option<String>,
    search: Option<Search>,
    page: u32,
) -> Result<Page, &'static str> {
    if page == 0 {
        return Err("invalid");
    }
    if let Some(search) = search {
        let client = active_session(&scope)?.ok_or("offline")?;
        let query = match search {
            Search::Person(id) => json!({"type":"IMAGE","personIds":[id],"order":"desc"}),
            Search::City(city) => json!({"type":"IMAGE","city":city,"order":"desc"}),
            Search::Smart(query) => json!({"type":"IMAGE","query":query}),
        };
        let result = search_photos(&client, query, page)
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
    let result = match (active_session(&scope)?, album_id) {
        (client, Some(album)) => {
            let cached = || {
                cached_photos(
                    &app_handle,
                    &scope,
                    Some(&album),
                    page,
                    "SELECT photo FROM offline_album_members WHERE scope=? AND album=? ORDER BY position LIMIT ? OFFSET ?",
                )
            };
            if let Some(client) = client {
                let query = json!({"type": "IMAGE", "order": "desc", "albumIds": [album]});
                search_photos(&client, query, page)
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
        (Some(client), None) => {
            fetch_page(&app_handle, &client, &scope, before.as_deref(), page).await
        }
        (None, None) => cached_page(&app_handle, &scope, before.as_deref(), page),
    };
    active_session(&scope)?;
    result
}

#[tauri::command]
pub async fn mobile_immich_months(
    app_handle: AppHandle,
    scope: String,
) -> Result<Vec<String>, &'static str> {
    let mut months: Vec<String> = match active_session(&scope)? {
        Some(client) => client
            .timeline_months()
            .await
            .map_err(request_error)?
            .into_iter()
            .filter_map(|bucket| bucket.time_bucket.get(..7).map(str::to_owned))
            .collect(),
        None => {
            let db = index(&app_handle)?;
            let mut statement = db
                .prepare(
                    "SELECT DISTINCT substr(taken,1,7) FROM timeline WHERE scope=? AND taken!=''",
                )
                .map_err(|_| STORAGE)?;
            statement
                .query_map([&scope], |row| row.get(0))
                .map_err(|_| STORAGE)?
                .collect::<Result<_, _>>()
                .map_err(|_| STORAGE)?
        }
    };
    active_session(&scope)?;
    months.retain(|month| NaiveDate::parse_from_str(&format!("{month}-01"), "%Y-%m-%d").is_ok());
    months.sort_unstable_by(|a, b| b.cmp(a));
    months.dedup();
    Ok(months)
}

#[tauri::command]
pub async fn mobile_immich_albums(scope: String) -> Result<Vec<Album>, &'static str> {
    let client = active_session(&scope)?.ok_or("offline")?;
    let mut albums = client.albums().await.map_err(request_error)?;
    active_session(&scope)?;
    albums.sort_by_cached_key(|album| album.album_name.to_lowercase());
    Ok(albums)
}
