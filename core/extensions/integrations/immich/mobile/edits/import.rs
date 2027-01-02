use super::{
    super::{
        super::uploads::file_time, UPLOAD, action_error, connection, idle, library_file, save,
    },
    AppHandle, Asset, Channel, ImageMetadata, Original, Photo, REQUESTS, Result, STORAGE,
    Serialize, Value, active_session, conflict, files, fs, get_primary_sidecar_path,
    is_supported_image_file, json, lock_sidecar, offline, original_for, read_edits, sync, timeline,
    write_file_atomic,
};
use crate::adjustments::mobile_resources;
use crate::platform::documents::Documents;
use std::path::Path;
use tauri::Manager;
use tokio::sync::oneshot;

#[derive(Serialize)]
#[serde(untagged)]
pub enum Imported {
    Published(save::Saved),
    Conflict { conflict: String },
}

pub(super) fn cache_original(original: &Original, path: &Path, digest: [u8; 20]) -> Result<()> {
    if original.path.is_file() {
        return if files::sha1_file(&original.path).map_err(|_| STORAGE)? == digest {
            Ok(())
        } else {
            Err("changed")
        };
    }
    let folder = original.path.parent().ok_or(STORAGE)?;
    fs::create_dir_all(folder).map_err(|_| STORAGE)?;
    let copy = tempfile::NamedTempFile::new_in(folder).map_err(|_| STORAGE)?;
    fs::copy(path, copy.path()).map_err(|_| STORAGE)?;
    if files::sha1_file(copy.path()).map_err(|_| STORAGE)? != digest {
        return Err("changed");
    }
    copy.persist_noclobber(&original.path)
        .map_err(|_| STORAGE)?;
    Ok(())
}

async fn publish(
    app: &AppHandle,
    scope: &str,
    original: &Original,
    path: &Path,
    candidate: Value,
    adjustments: Value,
) -> Result<save::Saved> {
    original.check_conflict()?;
    let client = active_session(scope)?.ok_or("offline")?;
    let (remote, updated) = original.remote(&client).await?;
    active_session(scope)?;
    let marker = original.path.with_file_name(format!(
        ".mobile-import-{}",
        sync::fingerprint(&json!(path))
    ));
    let stamp = |hash: &str| sync::fingerprint(&json!([path, hash]));
    {
        let _sidecar = lock_sidecar(&get_primary_sidecar_path(&original.path));
        let cached = original.local()?;
        let cached_hash = sync::fingerprint(&cached);
        let empty = json!({});
        if cached != remote && cached_hash != original.base()? {
            return Err("changed");
        }
        let merged = sync::combine(&remote, &candidate, true, None)?;
        let known = fs::read_to_string(&marker)
            .is_ok_and(|hash| hash == stamp(&sync::fingerprint(&remote)));
        let unchanged = remote == candidate || remote == merged;
        let fresh = remote == empty && cached == empty;
        // Matching original bytes cannot establish a common editing history.
        // Only a previously published project may diverge from its Immich edit.
        if !fresh && !unchanged && !known && !marker.try_exists().map_err(|_| STORAGE)? {
            return Err("independent");
        }
        if !conflict::preserves(&cached, &remote)? || !(fresh || unchanged || known) {
            let previous = if cached != remote && cached != empty {
                vec![
                    json!({"value":cached,"time":file_time(&get_primary_sidecar_path(&original.path))}),
                ]
            } else {
                Vec::new()
            };
            let staged =
                json!({"cached":cached_hash,"time":file_time(&get_primary_sidecar_path(path))});
            return original.conflict(
                &candidate,
                &remote,
                updated.as_deref(),
                previous,
                Some(staged),
            );
        }
        let next = if unchanged {
            &remote
        } else if fresh {
            &candidate
        } else {
            &merged
        };
        if cached != *next {
            sync::write_sidecar(&original.path, next).map_err(|_| STORAGE)?;
        }
    }
    original.reconcile(scope, false).await?;
    let saved = save::save(app, scope, original, adjustments).await?;
    write_file_atomic(&marker, stamp(&original.base()?).as_bytes()).map_err(|_| STORAGE)?;
    Ok(saved)
}

// A retry after a lost response must also check Immich before sending any bytes.
// Serialize this check and the upload across WebView reloads and editor imports.
async fn upload_original(
    scope: &str,
    source: &Path,
    wifi_only: Option<&AppHandle>,
    expected: Option<(&str, &'static str)>,
    progress: impl Fn(u64, u64) + Send + 'static,
) -> Result<(Asset, [u8; 20], bool)> {
    let _guard = UPLOAD.lock().await;
    let online = connection(scope)?.ok_or("offline")?;
    let client = &online.client;
    let path = source.to_owned();
    let digest = tauri::async_runtime::spawn_blocking(move || files::sha1_file(&path))
        .await
        .map_err(|_| STORAGE)?
        .map_err(|_| expected.map_or(STORAGE, |(_, error)| error))?;
    let checksum = hex::encode(digest);
    if let Some((digest, error)) = expected
        && digest != checksum
    {
        return Err(error);
    }
    if let Some(app) = wifi_only
        && !idle::wifi(app).await
    {
        return Err("wifi");
    }
    let (id, existing) = match client
        .check_upload(&checksum, &checksum)
        .await
        .map_err(action_error)?
    {
        Some(id) => (id, true),
        None => {
            if let Some(app) = wifi_only
                && !idle::wifi(app).await
            {
                return Err("wifi");
            }
            online.ensure_current(scope)?;
            let modified = file_time(source);
            let result = client
                .upload(source, &modified, &modified, progress)
                .await
                .map_err(action_error)?;
            (result.id, result.status == "duplicate")
        }
    };
    let asset = save::verified_asset(client, &id, &checksum, &online.user_id).await?;
    online.ensure_current(scope)?;
    Ok((asset, digest, existing))
}

// An unreachable server permits offline preparation, but is never evidence
// that the original is new. The upload path repeats this check under UPLOAD.
#[tauri::command]
pub async fn mobile_immich_check_source(
    app: AppHandle,
    scope: String,
    path: String,
    online: bool,
) -> Result<Value> {
    active_session(&scope)?;
    let (checksum, size) = app
        .state::<Documents>()
        .source_checksum(&path)
        .await
        .map_err(|_| "source")?;
    let mut existing = None;
    if let Some(account) = connection(&scope)?.filter(|_| online) {
        let client = &account.client;
        existing = match client.check_upload(&checksum, &checksum).await {
            Ok(None) => Some(false),
            Ok(Some(id)) => save::verified_asset(client, &id, &checksum, &account.user_id)
                .await
                .ok()
                .map(|_| true),
            Err(_) => None,
        };
        if account.ensure_current(&scope).is_err() {
            existing = None;
        }
    }
    active_session(&scope)?;
    Ok(json!({"checksum":checksum,"size":size,"existing":existing}))
}

#[derive(Serialize)]
pub struct Uploaded {
    photo: Photo,
    existing: bool,
}

#[tauri::command]
pub async fn mobile_immich_upload_original(
    app_handle: AppHandle,
    scope: String,
    path: String,
    progress: Channel<u64>,
    request_id: String,
    mobile: bool,
    staged_job: Option<String>,
    checksum: Option<String>,
) -> Result<Uploaded> {
    active_session(&scope)?.ok_or("offline")?;
    // The MediaStore version records original access at hashing time.
    // Reject redacted bytes before even a duplicate lookup sends the digest.
    if path.starts_with("device:") && path.split(':').nth(2) != Some("true") {
        return Err("permission");
    }
    let (cancel, canceled) = oneshot::channel();
    REQUESTS.lock().await.insert(request_id.clone(), cancel);
    let transfer = async {
        // Confirmation may be the only remaining work. Resolve by the committed
        // fingerprint before attempting a read through a now unavailable grant.
        if let Some(expected) = checksum.as_deref() {
            if !mobile && !idle::wifi(&app_handle).await {
                return Err("wifi");
            }
            let account = connection(&scope)?.ok_or("offline")?;
            let digest = files::decode_sha1_checksum(expected).ok_or("invalid")?;
            if let Some(id) = account.client.check_upload(expected, expected).await.map_err(action_error)? {
                let asset = save::verified_asset(&account.client, &id, expected, &account.user_id).await?;
                account.ensure_current(&scope)?;
                return Ok((asset, digest, true));
            }
        }
        let staging;
        let mut staged_checksum = None;
        let source = if let Some(job) = &staged_job {
            let (file, digest) = super::staging::original(&app_handle, &scope, job, &path)?;
            if checksum
                .as_ref()
                .is_some_and(|expected| expected != &digest)
            {
                return Err("missing-copy");
            }
            staged_checksum = Some(digest);
            file
        } else if path.starts_with("device:") {
            let cache = app_handle.path().app_cache_dir().map_err(|_| STORAGE)?;
            staging = tempfile::tempdir_in(cache).map_err(|_| STORAGE)?;
            app_handle
                .state::<Documents>()
                .copy_device(&path, staging.path())
                .await
                .map_err(|_| "permission")?
        } else if path.starts_with("source:") {
            let cache =
                crate::platform::documents::source_cache(&app_handle).map_err(|_| STORAGE)?;
            staging = tempfile::tempdir_in(cache).map_err(|_| STORAGE)?;
            app_handle
                .state::<Documents>()
                .copy_source(&path, staging.path())
                .await
                .map_err(|_| "source")?
        } else {
            library_file(&path)?
        };
        upload_original(
            &scope,
            &source,
            (!mobile).then_some(&app_handle),
            staged_checksum
                .as_deref()
                .map(|digest| (digest, "missing-copy"))
                .or_else(|| checksum.as_deref().map(|digest| (digest, "source"))),
            move |sent, total| {
                let _ = progress.send(sent.saturating_mul(100) / total.max(1));
            },
        )
        .await
    };
    let result = tokio::select! {
        _ = canceled => Err("canceled"),
        result = transfer => result,
    };
    REQUESTS.lock().await.remove(&request_id);
    let (asset, digest, existing) = result?;
    let photo = super::super::connection(&scope)?
        .ok_or("offline")?
        .photo(asset);
    timeline::remember(&app_handle, &scope, std::slice::from_ref(&photo), None)?;
    if let Some(job) = staged_job {
        super::staging::confirm(
            &app_handle,
            &scope,
            &job,
            &path,
            &hex::encode(digest),
            &photo.id,
        )
        .await?;
    }
    Ok(Uploaded { photo, existing })
}

#[tauri::command]
pub async fn mobile_immich_import(
    app_handle: AppHandle,
    scope: String,
    path: String,
    adjustments: Value,
) -> Result<Imported> {
    let source = library_file(&path)?;
    mobile_resources::fingerprint(&path, &adjustments).map_err(|_| "render")?;
    let candidate = {
        let _guard = lock_sidecar(&get_primary_sidecar_path(&source));
        let value = read_edits(&source)?;
        serde_json::from_value::<ImageMetadata>(value.clone()).map_err(|_| STORAGE)?;
        value
    };
    let (asset, digest, _) = upload_original(&scope, &source, None, None, |_, _| {}).await?;
    let id = asset.id.clone();
    let original = original_for(&app_handle, &scope, &asset)?;
    if original.asset_id != id || !is_supported_image_file(&asset.original_file_name) {
        return Err("invalid");
    }
    let _guard = original.lock().await;
    active_session(&scope)?;
    cache_original(&original, &source, digest)?;
    original.remember(&app_handle, &scope, &id)?;
    offline::record(&app_handle, &scope, &original)?;
    match publish(
        &app_handle,
        &scope,
        &original,
        &source,
        candidate,
        adjustments,
    )
    .await
    {
        Ok(saved) => Ok(Imported::Published(saved)),
        Err("conflict") => Ok(Imported::Conflict { conflict: id }),
        Err(error) => Err(error),
    }
}
