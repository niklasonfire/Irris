use super::super::{
    save::{Saved, linked_settings},
    timeline,
};
use super::{
    Asset, ImageMetadata, ImmichClient, Original, Photo, Result, STORAGE, active_session, files,
    get_primary_sidecar_path, is_asset_id, members, request_error, sync,
};
use crate::metadata::{history, sidecar::update_sidecar_recorded};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

#[tauri::command]
pub async fn mobile_immich_stacks(app_handle: AppHandle, scope: String) -> Result<Vec<Saved>> {
    let Some(client) = active_session(&scope)? else {
        return timeline::cached_stacks(&app_handle, &scope);
    };
    let stacks = client.stacks().await.map_err(request_error)?;
    active_session(&scope)?;
    let saved: Vec<_> = stacks
        .into_iter()
        .filter_map(|stack| {
            let members = stack.assets.iter().map(|a| a.id.clone()).collect();
            let checksums = super::super::gallery::stack_checksums(&stack);
            let cover = stack
                .assets
                .into_iter()
                .find(|a| a.id == stack.primary_asset_id && a.kind == "IMAGE" && !a.is_trashed)?;
            Some(Saved {
                checksums,
                cover: Photo::from(cover),
                members,
            })
        })
        .collect();
    timeline::replace_stacks(&app_handle, &scope, &saved)?;
    Ok(saved)
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub(super) source_id: String,
    snapshot_id: String,
    pub(super) output_id: Option<String>,
    fingerprint: String,
    link: Option<String>,
    name: String,
}

#[derive(Serialize)]
pub struct Stack {
    photos: Vec<Photo>,
    snapshots: Vec<Choice>,
}

fn settings(data: &ImageMetadata, source: &str, snapshot: &history::Snapshot) -> Option<Value> {
    if data
        .snapshots
        .iter()
        .filter(|s| s.id == snapshot.id)
        .count()
        != 1
    {
        return None;
    }
    if snapshot.extra.contains_key("immichOutput") {
        return linked_settings(data, snapshot, source);
    }
    let mut value = history::snapshot_adjustments(data, &snapshot.id)?;
    value.sort_all_objects();
    Some(value)
}

fn link_fingerprint(snapshot: &history::Snapshot) -> Option<String> {
    let mut link = snapshot.extra.get("immichOutput")?.clone();
    link.sort_all_objects();
    Some(sync::fingerprint(&link))
}

pub(super) async fn inspect(
    client: &ImmichClient,
    assets: &[Asset],
    only: Option<&str>,
) -> Result<Vec<Choice>> {
    let mut choices = Vec::new();
    for source in assets.iter().filter(|a| only.is_none_or(|id| a.id == id)) {
        let Some(entry) = client
            .metadata(&source.id, sync::EDITS_KEY)
            .await
            .map_err(request_error)?
        else {
            continue;
        };
        let Ok(data) = serde_json::from_value::<ImageMetadata>(entry.value) else {
            continue;
        };
        for snapshot in &data.snapshots {
            let Some(value) = settings(&data, &source.id, snapshot) else {
                continue;
            };
            let output_id = if let Some(link) = snapshot.extra.get("immichOutput") {
                let Some(output) = assets.iter().find(|a| {
                    a.id != source.id && link["assetId"] == a.id && a.owner_id == source.owner_id
                }) else {
                    continue;
                };
                if let Some(checksum) = link.get("checksum") {
                    let Some(expected) = checksum.as_str().and_then(files::decode_sha1_checksum)
                    else {
                        continue;
                    };
                    if output
                        .checksum
                        .as_deref()
                        .and_then(files::decode_sha1_checksum)
                        != Some(expected)
                    {
                        continue;
                    }
                }
                Some(output.id.clone())
            } else {
                None
            };
            choices.push(Choice {
                source_id: source.id.clone(),
                snapshot_id: snapshot.id.clone(),
                output_id,
                fingerprint: sync::fingerprint(&value),
                link: link_fingerprint(snapshot),
                name: snapshot.name.clone(),
            });
        }
    }
    Ok(choices)
}

pub(super) fn origin<'a>(choices: &'a [Choice], cover: &str) -> Option<&'a str> {
    let mut sources = choices
        .iter()
        .filter(|s| s.output_id.as_deref() == Some(cover))
        .map(|s| s.source_id.as_str());
    let first = sources.next()?;
    sources.all(|id| id == first).then_some(first)
}

#[tauri::command]
pub async fn mobile_immich_stack(scope: String, asset_id: String) -> Result<Stack> {
    if !is_asset_id(&asset_id) {
        return Err("invalid");
    }
    let client = active_session(&scope)?.ok_or("offline")?;
    let mut assets = members(&client, &asset_id).await?;
    assets.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    let snapshots = inspect(&client, &assets, None).await?;
    active_session(&scope)?;
    Ok(Stack {
        photos: assets.into_iter().map(Photo::from).collect(),
        snapshots,
    })
}

impl Choice {
    pub(super) fn apply(&self, original: &Original) -> Result<()> {
        let record = history::Record {
            kind: history::Kind::Snapshot,
            label: Some(self.name.clone()),
        };
        let mut applied = false;
        update_sidecar_recorded(
            &get_primary_sidecar_path(&original.path),
            &original.path,
            Some(&record),
            |data| {
                let Some(snapshot) = data.snapshots.iter().find(|s| s.id == self.snapshot_id)
                else {
                    return;
                };
                if self.source_id != original.asset_id || link_fingerprint(snapshot) != self.link {
                    return;
                }
                if let Some(value) = settings(data, &original.asset_id, snapshot)
                    && sync::fingerprint(&value) == self.fingerprint
                {
                    data.adjustments = value;
                    applied = true;
                }
            },
        )
        .map_err(|_| STORAGE)?;
        applied.then_some(()).ok_or("changed")
    }
}
