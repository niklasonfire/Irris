use super::super::{save, timeline};
use super::{
    BASE, CONFLICT, ImageMetadata, Original, Result, STORAGE, active_session,
    get_primary_sidecar_path, lock_sidecar, lookup, sync, write_file_atomic,
};
use crate::{library::sidecars::resolve_for_editor, metadata::history};
use serde_json::{Value, json};
use std::{collections::BTreeSet, fs};
use tauri::AppHandle;

fn parse(value: &Value) -> Result<ImageMetadata> {
    serde_json::from_value(value.clone()).map_err(|_| "invalid")
}

pub(super) fn preserves(local: &Value, remote: &Value) -> Result<bool> {
    let local = parse(local)?;
    let remote = parse(remote)?;
    if local
        .extra
        .keys()
        .any(|key| !remote.extra.contains_key(key))
    {
        return Ok(false);
    }
    let mut keys = BTreeSet::new();
    for snapshot in &local.snapshots {
        if !snapshot.extra.contains_key("immichOutput") {
            continue;
        }
        let mut matches = remote.snapshots.iter().filter(|s| s.id == snapshot.id);
        let Some(next) = matches.next() else {
            return Ok(false);
        };
        if matches.next().is_some()
            || next.adjustments != snapshot.adjustments
            || next.version != snapshot.version
            || next.extra != snapshot.extra
        {
            return Ok(false);
        }
        history::references(&snapshot.adjustments, &local.blobs, &mut keys);
    }
    Ok(keys
        .into_iter()
        .all(|key| local.blobs.get(key) == remote.blobs.get(key)))
}

impl Original {
    fn comparison(&self) -> Result<Value> {
        let bytes = fs::read(self.path.with_file_name(CONFLICT)).map_err(|_| STORAGE)?;
        let data: Value = serde_json::from_slice(&bytes).map_err(|_| STORAGE)?;
        if !data["local"].is_object() || !data["remote"].is_object() {
            return Err("invalid");
        }
        Ok(data)
    }

    fn variant(&self, value: &Value, time: &Value) -> Result<Value> {
        let mut adjustments = parse(value)?.adjustments;
        resolve_for_editor(&mut adjustments, &self.path);
        Ok(json!({"time":time,"adjustments":adjustments,"device":value["deviceName"].as_str()}))
    }
}

#[derive(serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    asset_id: String,
    filename: String,
    conflict: bool,
    outputs: i64,
    revision: String,
}

pub(crate) fn projects(
    app: &AppHandle,
    scope: &str,
    asset_id: Option<&str>,
) -> Result<Vec<Project>> {
    let sources = if let Some(id) = asset_id {
        let Some(original) = lookup(app, scope, id)? else {
            return Ok(Vec::new());
        };
        vec![(original, 0)]
    } else {
        save::sources(app, scope)?
    };
    let mut pending = Vec::new();
    for (original, outputs) in sources {
        let conflict = original
            .path
            .with_file_name(CONFLICT)
            .try_exists()
            .map_err(|_| STORAGE)?;
        if asset_id.is_some() && !conflict {
            continue;
        }
        let _sidecar = lock_sidecar(&get_primary_sidecar_path(&original.path));
        let local = sync::fingerprint(&original.local()?);
        if !conflict && outputs == 0 && local == original.base()? {
            continue;
        }
        let comparison = if conflict {
            Some(sync::fingerprint(&original.comparison()?))
        } else {
            None
        };
        pending.push(Project {
            asset_id: original.asset_id,
            filename: original
                .path
                .file_name()
                .and_then(|v| v.to_str())
                .ok_or(STORAGE)?
                .to_owned(),
            conflict,
            outputs,
            revision: sync::fingerprint(&json!([local, comparison])),
        });
    }
    pending.sort_by(|a, b| a.asset_id.cmp(&b.asset_id));
    Ok(pending)
}

#[tauri::command]
pub async fn mobile_immich_projects(
    app_handle: AppHandle,
    scope: String,
    asset_id: Option<String>,
) -> Result<Vec<Project>> {
    let result = projects(&app_handle, &scope, asset_id.as_deref())?;
    active_session(&scope)?;
    Ok(result)
}

#[tauri::command]
pub async fn mobile_immich_compare(
    app_handle: AppHandle,
    scope: String,
    asset_id: String,
) -> Result<Value> {
    let original = lookup(&app_handle, &scope, &asset_id)?.ok_or("invalid")?;
    let _guard = original.lock().await;
    active_session(&scope)?;
    let data = original.comparison()?;
    let local_time = data["staged"].get("time").cloned().unwrap_or_else(|| {
        fs::metadata(get_primary_sidecar_path(&original.path))
            .and_then(|m| m.modified())
            .ok()
            .map(|t| json!(chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339()))
            .unwrap_or_else(|| data["detectedAt"].clone())
    });
    let remote_time = data["updatedAt"]
        .as_str()
        .unwrap_or_else(|| data["detectedAt"].as_str().unwrap_or_default());
    let base_time = fs::metadata(original.path.with_file_name(BASE))
        .and_then(|m| m.modified())
        .ok()
        .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339());
    let photo: Option<String> = timeline::index(&app_handle)?
        .query_row(
            "SELECT coalesce((SELECT photo FROM catalog_assets WHERE scope=?1 AND id=?2),
                         (SELECT photo FROM timeline WHERE scope=?1 AND id=?2))",
            rusqlite::params![scope, original.asset_id],
            |r| r.get(0),
        )
        .map_err(|_| STORAGE)?;
    let photo = photo.and_then(|v| serde_json::from_str::<Value>(&v).ok());
    Ok(json!({
        "baseAt": base_time,
        "photo": photo,
        "path": original.path,
        "token": sync::fingerprint(&data),
        "local": original.variant(&data["local"], &local_time)?,
        "remote": original.variant(&data["remote"], &json!(remote_time))?,
    }))
}

#[tauri::command]
pub async fn mobile_immich_resolve(
    app_handle: AppHandle,
    scope: String,
    asset_id: String,
    token: String,
    remote: bool,
    name: String,
) -> Result<()> {
    let original = lookup(&app_handle, &scope, &asset_id)?.ok_or("invalid")?;
    let _guard = original.lock().await;
    let mut data = original.comparison()?;
    if sync::fingerprint(&data) != token {
        return Err("conflict");
    }
    let online = super::super::connection(&scope)?.ok_or("offline")?;
    let (current, updated) = original.remote(&online.client).await?;
    online.ensure_current(&scope)?;
    {
        let _sidecar = lock_sidecar(&get_primary_sidecar_path(&original.path));
        let cached = original.local()?;
        let staged = data
            .get("staged")
            .filter(|info| info["cached"] == sync::fingerprint(&cached))
            .cloned();
        let local = if staged.is_some() {
            data["local"].clone()
        } else {
            cached
        };
        if current != data["remote"]
            || local != data["local"]
            || data["updatedAt"].as_str() != updated.as_deref()
        {
            let mut earlier = match data["earlier"].take() {
                Value::Array(values) => values,
                _ => Vec::new(),
            };
            if current != data["remote"] {
                earlier.push(json!({"value":data["remote"].take(),"time":data["updatedAt"]}));
            }
            if local != data["local"] {
                earlier.push(json!({"value":data["local"].take(),"time":data["detectedAt"]}));
            }
            return original.conflict(&local, &current, updated.as_deref(), earlier, staged);
        }
        let mut merged = sync::combine(&local, &current, remote, Some(name))?;
        if let Some(earlier) = data["earlier"].as_array() {
            for old in earlier {
                let snapshot = format!("Irris · {}", old["time"].as_str().unwrap_or_default());
                merged = sync::combine(&merged, &old["value"], false, Some(snapshot))?;
            }
        }
        sync::write_sidecar(&original.path, &merged).map_err(|_| STORAGE)?;
        write_file_atomic(
            &original.path.with_file_name(BASE),
            sync::fingerprint(&current).as_bytes(),
        )
        .map_err(|_| STORAGE)?;
        fs::remove_file(original.path.with_file_name(CONFLICT)).map_err(|_| STORAGE)?;
    }
    Ok(())
}
