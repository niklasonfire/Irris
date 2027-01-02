use super::{
    super::{client::is_asset_id, files, registry::AssetDetails, resolve, sync},
    Asset, ImmichClient, Photo, REQUESTS, STORAGE, active_session, offline, request_error,
    timeline,
};
use crate::{
    decode::formats::{is_raw_file, is_supported_image_file},
    library::file_ops::write_file_atomic,
    metadata::sidecar::{ImageMetadata, get_primary_sidecar_path, lock_sidecar},
};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    io::ErrorKind,
    path::PathBuf,
    sync::{Arc, LazyLock, Weak},
};
use tauri::{AppHandle, Manager, ipc::Channel};
use tokio::sync::{Mutex, OwnedMutexGuard, oneshot};

pub mod conflict;
pub mod import;
mod local;
mod reconcile;
pub mod stack;
pub mod staging;

type Result<T> = std::result::Result<T, &'static str>;
pub(crate) const BASE: &str = ".mobile-base";
pub(super) const CONFLICT: &str = ".mobile-conflict.json";

#[derive(Serialize,Clone)]
#[serde(rename_all = "camelCase")]
pub struct Original {
    pub asset_id: String,
    pub path: PathBuf,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Open {
    Choices {
        choices: Vec<Photo>,
    },
    Editor {
        #[serde(flatten)]
        original: Original,
        offline: bool,
        adopted: bool,
    },
}

pub(super) fn root(app: &AppHandle, scope: &str) -> Result<PathBuf> {
    active_session(scope)?;
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| STORAGE)?
        .join("immich-originals")
        .join(scope))
}

pub(super) fn lookup(app: &AppHandle, scope: &str, cover: &str) -> Result<Option<Original>> {
    lookup_in(&timeline::index(app)?, &root(app, scope)?, scope, cover)
}

pub(super) fn lookup_in(
    db: &rusqlite::Connection,
    root: &std::path::Path,
    scope: &str,
    cover: &str,
) -> Result<Option<Original>> {
    db.query_row(
        "SELECT asset, filename FROM originals WHERE scope=? AND cover=?",
        params![scope, cover],
        |row| {
            let asset_id: String = row.get(0)?;
            let filename: String = row.get(1)?;
            Ok(Original {
                path: root.join(&asset_id).join(filename),
                asset_id,
            })
        },
    )
    .optional()
    .map_err(|_| STORAGE)
}

fn shared(value: Value) -> Value {
    let mut value = sync::shared(value);
    value.sort_all_objects();
    value
}

fn read_edits(path: &std::path::Path) -> Result<Value> {
    match fs::read(get_primary_sidecar_path(path)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(shared)
            .map_err(|_| STORAGE),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(json!({})),
        Err(_) => Err(STORAGE),
    }
}

impl Original {
    pub(super) fn remember(&self, app: &AppHandle, scope: &str, cover: &str) -> Result<()> {
        let filename = self
            .path
            .file_name()
            .and_then(|f| f.to_str())
            .ok_or(STORAGE)?;
        let mut db = timeline::index(app)?;
        let tx = db.transaction().map_err(|_| STORAGE)?;
        for id in [cover, self.asset_id.as_str()] {
            tx.execute(
                "INSERT OR REPLACE INTO originals(scope,cover,asset,filename) VALUES (?,?,?,?)",
                params![scope, id, self.asset_id, filename],
            )
            .map_err(|_| STORAGE)?;
        }
        tx.commit().map_err(|_| STORAGE)
    }

    pub(super) async fn lock(&self) -> OwnedMutexGuard<()> {
        static LOCKS: LazyLock<Mutex<HashMap<PathBuf, Weak<Mutex<()>>>>> =
            LazyLock::new(Default::default);
        let lock = {
            let mut locks = LOCKS.lock().await;
            locks.retain(|_, lock| lock.strong_count() > 0);
            let slot = locks.entry(self.path.with_file_name(BASE)).or_default();
            slot.upgrade().unwrap_or_else(|| {
                let lock = Arc::new(Mutex::new(()));
                *slot = Arc::downgrade(&lock);
                lock
            })
        };
        lock.lock_owned().await
    }

    pub(super) fn local(&self) -> Result<Value> {
        read_edits(&self.path)
    }

    fn conflict<T>(
        &self,
        local: &Value,
        remote: &Value,
        updated: Option<&str>,
        earlier: Vec<Value>,
        staged: Option<Value>,
    ) -> Result<T> {
        let conflict = json!({
            "staged": staged,
            "earlier": earlier,
            "local": local,
            "remote": remote,
            "updatedAt": updated,
            "detectedAt": chrono::Utc::now().to_rfc3339(),
        });
        write_file_atomic(
            &self.path.with_file_name(CONFLICT),
            &serde_json::to_vec(&conflict).map_err(|_| STORAGE)?,
        )
        .map_err(|_| STORAGE)?;
        Err("conflict")
    }

    async fn remote(&self, client: &ImmichClient) -> Result<(Value, Option<String>)> {
        let entry = client
            .metadata(&self.asset_id, sync::EDITS_KEY)
            .await
            .map_err(request_error)?;
        Ok(match entry {
            Some(entry) if entry.value.is_object() => (shared(entry.value), Some(entry.updated_at)),
            Some(_) => return Err("invalid"),
            None => (json!({}), None),
        })
    }

    fn base(&self) -> Result<String> {
        match fs::read_to_string(self.path.with_file_name(BASE)) {
            Ok(hash) => Ok(hash),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(sync::fingerprint(&json!({}))),
            Err(_) => Err(STORAGE),
        }
    }

    pub(super) fn dirty(&self) -> Result<bool> {
        let _guard = lock_sidecar(&get_primary_sidecar_path(&self.path));
        Ok(sync::fingerprint(&self.local()?) != self.base()?)
    }

    pub(super) fn check_conflict(&self) -> Result<()> {
        if self
            .path
            .with_file_name(CONFLICT)
            .try_exists()
            .map_err(|_| STORAGE)?
        {
            return Err("conflict");
        }
        Ok(())
    }

    pub(super) async fn reconcile(&self, scope: &str, opening: bool) -> Result<()> {
        self.reconcile_metadata(scope, opening, true).await
    }

    async fn reconcile_metadata(&self, scope: &str, opening: bool, publish: bool) -> Result<()> {
        self.check_conflict()?;
        use reconcile::Decision;
        let online = super::connection(scope)?.ok_or("offline")?;
        let client = &online.client;
        let base_path = self.path.with_file_name(BASE);
        let known = base_path.try_exists().map_err(|_| STORAGE)?;
        let base = self.base()?;
        let (remote, updated) = self.remote(client).await?;
        online.ensure_current(scope)?;
        let local = {
            let sidecar = get_primary_sidecar_path(&self.path);
            let _guard = lock_sidecar(&sidecar);
            let local = self.local()?;
            let current = sync::fingerprint(&remote);
            let decision = if sidecar.try_exists().map_err(|_| STORAGE)? {
                reconcile::decide(
                    known.then_some(base.as_str()),
                    &sync::fingerprint(&local),
                    &current,
                    &sync::fingerprint(&json!({})),
                )
            } else {
                Decision::Pull
            };
            match decision {
                Decision::Agreed => {
                    if known && current == base {
                        return Ok(());
                    }
                    return write_file_atomic(&base_path, current.as_bytes()).map_err(|_| STORAGE);
                }
                Decision::Pull => {
                    if local != remote {
                        if !opening {
                            return Err("changed");
                        }
                        // A remote-only edit must not erase protected export links or blobs.
                        let next = if conflict::preserves(&local, &remote)? {
                            remote
                        } else {
                            sync::combine(&local, &remote, true, None)?
                        };
                        sync::write_sidecar(&self.path, &next).map_err(|_| STORAGE)?;
                    }
                    return write_file_atomic(&base_path, current.as_bytes()).map_err(|_| STORAGE);
                }
                Decision::Independent => return Err("independent"),
                Decision::Compare if local["adjustments"] == remote["adjustments"] => {
                    let merged = sync::combine(&local, &remote, false, None)?;
                    sync::write_sidecar(&self.path, &merged).map_err(|_| STORAGE)?;
                    write_file_atomic(&base_path, current.as_bytes()).map_err(|_| STORAGE)?;
                    if !publish || merged == remote {
                        return Ok(());
                    }
                    merged
                }
                Decision::Compare => {
                    return self.conflict(&local, &remote, updated.as_deref(), Vec::new(), None);
                }
                Decision::Push if !publish => return Ok(()),
                Decision::Push => local,
            }
        };
        let (current, timestamp) = self.remote(client).await?;
        online.ensure_current(scope)?;
        if current == local {
            return write_file_atomic(&base_path, sync::fingerprint(&local).as_bytes())
                .map_err(|_| STORAGE);
        }
        if current != remote {
            return self.conflict(&local, &current, timestamp.as_deref(), Vec::new(), None);
        }
        client
            .set_metadata(&self.asset_id, sync::EDITS_KEY, &local)
            .await
            .map_err(request_error)?;
        let (confirmed, updated) = self.remote(client).await?;
        online.ensure_current(scope)?;
        if confirmed != local {
            if confirmed == remote {
                return Err("changed");
            }
            return self.conflict(&local, &confirmed, updated.as_deref(), Vec::new(), None);
        }
        write_file_atomic(&base_path, sync::fingerprint(&local).as_bytes()).map_err(|_| STORAGE)
    }
}

async fn members(client: &ImmichClient, cover: &str) -> Result<Vec<Asset>> {
    let stacks = client.stacks().await.map_err(request_error)?;
    let mut assets = match stacks
        .into_iter()
        .find(|stack| stack.assets.iter().any(|a| a.id == cover))
    {
        Some(stack) => stack.assets,
        None => vec![client.asset(cover).await.map_err(request_error)?],
    };
    assets.retain(|a| {
        !a.is_trashed && a.kind == "IMAGE" && is_supported_image_file(&a.original_file_name)
    });
    Ok(assets)
}

pub(super) enum Source {
    Choices(Vec<Photo>),
    Original(Original),
}

fn original_for(app: &AppHandle, scope: &str, source: &Asset) -> Result<Original> {
    Ok(lookup(app, scope, &source.id)?.unwrap_or(Original {
        path: resolve::cache_path(source, &root(app, scope)?),
        asset_id: source.id.clone(),
    }))
}

pub(super) async fn source(
    app: &AppHandle,
    scope: &str,
    cover: &str,
    choice: Option<&str>,
) -> Result<Source> {
    if !is_asset_id(cover) {
        return Err("invalid");
    }
    let client = active_session(scope)?;
    let original = match lookup(app, scope, cover)? {
        Some(original) => original,
        None => {
            let client = client.as_deref().ok_or("offline")?;
            let mut assets = members(client, cover).await?;
            if assets.len() > 1 && choice.is_none() {
                let links = stack::inspect(client, &assets, None).await?;
                if let Some(source) = stack::origin(&links, cover) {
                    assets.retain(|a| a.id == source);
                } else {
                    assets.retain(|a| !links.iter().any(|s| s.output_id.as_deref() == Some(&a.id)));
                }
            }
            if choice.is_none()
                && assets
                    .iter()
                    .filter(|a| is_raw_file(&a.original_file_name))
                    .count()
                    == 1
            {
                assets.retain(|a| is_raw_file(&a.original_file_name));
            }
            if choice.is_none() && assets.len() > 1 {
                return Ok(Source::Choices(
                    assets.into_iter().map(Photo::from).collect(),
                ));
            }
            let source = assets
                .into_iter()
                .find(|a| choice.is_none_or(|id| a.id == id))
                .ok_or("invalid")?;
            original_for(app, scope, &source)?
        }
    };
    if choice.is_some_and(|id| id != original.asset_id) {
        return Err("changed");
    }
    Ok(Source::Original(original))
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(tag = "phase", rename_all = "camelCase")]
pub enum OpenProgress {
    Download { percent: Option<u8> },
    Preparing,
}

async fn open(
    app: &AppHandle,
    scope: &str,
    cover: &str,
    choice: Option<&str>,
    pin: Option<(&Photo, &str)>,
    restore: Option<&stack::Choice>,
    allow_metered: bool,
    detail: bool,
    local: Option<&local::Local>,
    link_only: bool,
    mut progress: impl FnMut(OpenProgress),
) -> Result<Open> {
    let matched = if choice.is_none() && restore.is_none() && !detail && pin.is_none() {
        local
            .map(|source| source.verified(app, scope, cover))
            .transpose()?
            .flatten()
    } else {
        None
    };
    if link_only && matched.is_none() {
        return Err("changed");
    }
    let original = if let Some(source) = &matched {
        source.original.clone()
    } else if let Some(selected) = restore {
        if pin.is_some() || !is_asset_id(cover) {
            return Err("invalid");
        }
        let client = active_session(scope)?.ok_or("offline")?;
        let assets = members(&client, cover).await?;
        let source = assets
            .iter()
            .find(|a| a.id == selected.source_id)
            .ok_or("changed")?;
        let choices = stack::inspect(&client, &assets, Some(&source.id)).await?;
        if !choices.contains(selected) {
            return Err("changed");
        }
        let original = original_for(app, scope, source)?;
        if original.asset_id != selected.source_id {
            return Err("changed");
        }
        original
    } else {
        match source(app, scope, cover, choice).await? {
            Source::Choices(choices) => return Ok(Open::Choices { choices }),
            Source::Original(original) => original,
        }
    };
    if detail && (original.asset_id != cover || pin.is_some() || restore.is_some()) {
        return Err("invalid");
    }
    let _guard = original.lock().await;
    let client = active_session(scope)?;
    if let Some(source) = &matched {
        if !offline::complete(app, scope, &original)? {
            if let Err(reason) = source.cache(app).await {
                if link_only || client.is_none() || reason == STORAGE {
                    return Err(reason);
                }
            }
        }
    }
    if !offline::complete(app, scope, &original)? {
        let client = client.as_deref().ok_or("offline")?;
        let source = client
            .asset(&original.asset_id)
            .await
            .map_err(request_error)?;
        if source.id != original.asset_id || source.is_trashed {
            return Err("invalid");
        }
        fs::create_dir_all(original.path.parent().ok_or(STORAGE)?).map_err(|_| STORAGE)?;
        let expected = source.exif_info.and_then(|info| info.bytes);
        let details = AssetDetails {
            modified: source.file_modified_at,
            checksum: source.checksum,
            original_path: source.original_path,
        };
        if !allow_metered && !super::idle::wifi(app).await {
            return Err("metered");
        }
        // A cache hit never enters the transfer phase. Signal a download even
        // while waiting for headers, before a byte count is available.
        progress(OpenProgress::Download { percent: None });
        files::fetch_original(
            client,
            &original.asset_id,
            &original.path,
            &details,
            |bytes, total| {
                let percent = total
                    .or(expected)
                    .filter(|s| *s > 0)
                    .map(|size| (bytes.saturating_mul(100) / size).min(100) as u8);
                progress(OpenProgress::Download { percent });
            },
        )
        .await
        .map_err(|error| {
            if error.contains("os error 28") {
                STORAGE
            } else {
                request_error(error)
            }
        })?;
        let length = fs::metadata(&original.path).map_err(|_| STORAGE)?.len();
        if length == 0 || expected.is_some_and(|size| size > 0 && size != length) {
            fs::remove_file(&original.path).map_err(|_| STORAGE)?;
            return Err("invalid");
        }
    }
    active_session(scope)?;
    if pin.is_none() {
        // Cached and unsized originals do not send a 100% transfer event.
        progress(OpenProgress::Preparing);
    }
    files::mark_used(&original.path);
    original.remember(
        app,
        scope,
        if restore.is_some() {
            &original.asset_id
        } else {
            cover
        },
    )?;
    offline::record(app, scope, &original)?;
    if detail {
        return Ok(Open::Editor {
            original,
            offline: client.is_none(),
            adopted: false,
        });
    }
    if matched.is_some() && client.is_none() && !original.path.with_file_name(BASE).exists() {
        write_file_atomic(
            &original.path.with_file_name(BASE),
            sync::fingerprint(&json!({})).as_bytes(),
        )
        .map_err(|_| STORAGE)?;
    }
    let offline = match original
        .reconcile_metadata(scope, true, pin.is_none())
        .await
    {
        Ok(()) => false,
        Err("offline" | "unauthorized" | "forbidden")
            if original.path.with_file_name(BASE).is_file() =>
        {
            original.local()?;
            true
        }
        Err(error) => return Err(error),
    };
    let adopted = if !offline && let Some(local) = &matched {
        local.adopt(app)?
    } else {
        false
    };
    if link_only {
        return Ok(Open::Editor {
            original,
            offline,
            adopted,
        });
    }
    if let Some((photo, owner)) = pin {
        if photo.id != cover {
            return Err("invalid");
        }
        offline::pin(app, scope, &original, photo, owner).await?;
    } else {
        if let Some(selected) = restore {
            active_session(scope)?;
            selected.apply(&original)?;
        }
        offline::editing(&original);
    }
    Ok(Open::Editor {
        original,
        offline,
        adopted,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    #[serde(default)]
    allow_metered: bool,
    #[serde(default)]
    detail: bool,
    local: Option<local::Local>,
    #[serde(default)]
    link_only: bool,
    asset_id: String,
    source_id: Option<String>,
    pin: Option<Photo>,
    album_id: Option<String>,
    restore: Option<stack::Choice>,
}

#[tauri::command]
pub async fn mobile_immich_open(
    app_handle: AppHandle,
    scope: String,
    selection: Selection,
    request_id: String,
    progress: Channel<OpenProgress>,
) -> Result<Open> {
    let Selection {
        allow_metered,
        detail,
        local,
        link_only,
        asset_id,
        source_id,
        pin,
        album_id,
        restore,
    } = selection;
    let (cancel, canceled) = oneshot::channel();
    REQUESTS.lock().await.insert(request_id.clone(), cancel);
    let mut sent = None;
    let report = |event| {
        if sent != Some(event) {
            sent = Some(event);
            let _ = progress.send(event);
        }
    };
    let result = tokio::select! {
        _ = canceled => Err("canceled"),
        result = open(&app_handle, &scope, &asset_id, source_id.as_deref(), pin.as_ref().map(|photo| (photo, album_id.as_deref().unwrap_or_default())), restore.as_ref(), allow_metered, detail, local.as_ref(),link_only, report) => result,
    };
    REQUESTS.lock().await.remove(&request_id);
    active_session(&scope)?;
    result
}

#[tauri::command]
pub async fn mobile_immich_sync(
    app_handle: AppHandle,
    scope: String,
    asset_id: String,
) -> Result<()> {
    let original = lookup(&app_handle, &scope, &asset_id)?.ok_or("invalid")?;
    let _guard = original.lock().await;
    original.reconcile(&scope, false).await
}
