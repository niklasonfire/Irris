use super::{
    super::{super::uploads::file_time, save},
    AppHandle, ImageMetadata, Original, Result, STORAGE, Serialize, Value, active_session,
    conflict, files, fs, get_primary_sidecar_path, is_supported_image_file, json, lock_sidecar,
    offline, original_for, read_edits, request_error, sync, write_file_atomic,
};
use crate::{adjustments::mobile_resources, platform::android::get_android_internal_library_root};
use std::path::Path;

#[derive(Serialize)]
#[serde(untagged)]
pub enum Imported {
    Published(save::Saved),
    Conflict { conflict: String },
}

fn cache_original(original: &Original, path: &Path, digest: [u8; 20]) -> Result<()> {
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
    let marker = original.path.with_file_name(".mobile-import");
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

#[tauri::command]
pub async fn mobile_immich_import(
    app_handle: AppHandle,
    scope: String,
    path: String,
    adjustments: Value,
) -> Result<Imported> {
    let client = active_session(&scope)?.ok_or("offline")?;
    let root = get_android_internal_library_root()
        .map_err(|_| STORAGE)?
        .canonicalize()
        .map_err(|_| STORAGE)?;
    let source = Path::new(&path).canonicalize().map_err(|_| STORAGE)?;
    if !source.starts_with(root) || !is_supported_image_file(&source) || !source.is_file() {
        return Err("invalid");
    }
    mobile_resources::fingerprint(&path, &adjustments).map_err(|_| "render")?;
    let candidate = {
        let _guard = lock_sidecar(&get_primary_sidecar_path(&source));
        let value = read_edits(&source)?;
        serde_json::from_value::<ImageMetadata>(value.clone()).map_err(|_| STORAGE)?;
        value
    };
    let digest = files::sha1_file(&source).map_err(|_| STORAGE)?;
    let checksum = hex::encode(digest);
    let id = match client
        .check_upload(&checksum, &checksum)
        .await
        .map_err(request_error)?
    {
        Some(id) => id,
        None => {
            active_session(&scope)?;
            let modified = file_time(&source);
            client
                .upload(&source, &modified, &modified, |_, _| {})
                .await
                .map_err(request_error)?
                .id
        }
    };
    let owner = client.me().await.map_err(request_error)?.id;
    let asset = save::verified_asset(&client, &id, &checksum, &owner).await?;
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
