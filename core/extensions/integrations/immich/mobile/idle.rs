use super::{STORAGE, active_session, config, resolve_thumbnail_cache_dir, storage, timeline};
use crate::platform::documents::Documents;
use rusqlite::OptionalExtension;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

struct Budget {
    scope: String,
    used: u64,
    writes: u64,
    limit: u64,
}
static BUDGET: Mutex<Option<Budget>> = Mutex::new(None);

pub(super) fn invalidate() {
    *BUDGET.lock().unwrap() = None;
}

pub(super) fn fits(scope: &str, bytes: u64) -> bool {
    let (global, writes) = storage::thumbnail_budget();
    BUDGET.lock().unwrap().as_ref().is_some_and(|budget| {
        let used = budget
            .used
            .saturating_add(writes.saturating_sub(budget.writes));
        budget.scope == scope && bytes <= global.min(budget.limit).saturating_sub(used)
    })
}

pub(super) async fn wifi(app: &AppHandle) -> bool {
    app.state::<Documents>().unmetered_wifi().await
}

#[tauri::command]
pub async fn mobile_immich_idle_start(
    app_handle: AppHandle,
    scope: String,
) -> Result<bool, &'static str> {
    if active_session(&scope)?.is_none() || !wifi(&app_handle).await {
        return Ok(false);
    }
    tauri::async_runtime::spawn_blocking(move || {
        // Count existing files even before RapidRAW's first delayed prune.
        let (_, writes) = storage::thumbnail_budget();
        let dir = resolve_thumbnail_cache_dir(&app_handle).map_err(|_| STORAGE)?;
        let mut used = 0u64;
        for entry in dir.read_dir().map_err(|_| STORAGE)? {
            let meta = entry
                .and_then(|entry| entry.metadata())
                .map_err(|_| STORAGE)?;
            if meta.is_file() {
                used = used.saturating_add(meta.len());
            }
        }
        let db = timeline::index(&app_handle)?;
        let gb = db
            .query_row(
                "SELECT gb FROM mobile_limits WHERE scope=?",
                [&scope],
                |row| row.get::<_, u32>(0),
            )
            .optional()
            .map_err(|_| STORAGE)?
            .unwrap_or_else(|| config::load(&app_handle).cache_limit_gb);
        let originals = db
            .query_row(
                "SELECT COALESCE(SUM(bytes),0) FROM mobile_cache WHERE scope=?",
                [&scope],
                |row| row.get::<_, i64>(0),
            )
            .map_err(|_| STORAGE)?;
        let originals = u64::try_from(originals).map_err(|_| STORAGE)?;
        let limit = (u64::from(gb) << 30).saturating_sub(originals);
        active_session(&scope)?;
        *BUDGET.lock().unwrap() = Some(Budget {
            scope: scope.clone(),
            used,
            writes,
            limit,
        });
        Ok(fits(&scope, 1))
    })
    .await
    .map_err(|_| STORAGE)?
}
