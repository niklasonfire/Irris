use super::{super::client::Album, active_session, connection, is_asset_id, request_error};
use reqwest::Method;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
struct UserId {
    id: String,
}

#[derive(Deserialize)]
struct AlbumUser {
    user: UserId,
    role: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerAlbum {
    #[serde(flatten)]
    album: Album,
    owner_id: Option<String>,
    #[serde(default)]
    album_users: Vec<AlbumUser>,
}

#[derive(Serialize)]
pub struct MobileAlbum {
    #[serde(flatten)]
    album: Album,
    editable: bool,
}

#[tauri::command]
pub async fn mobile_immich_albums(
    scope: String,
    asset_id: Option<String>,
) -> Result<Vec<MobileAlbum>, &'static str> {
    if asset_id.as_deref().is_some_and(|id| !is_asset_id(id)) {
        return Err("invalid");
    }
    let online = connection(&scope)?.ok_or("offline")?;
    let request = online.client.request(Method::GET, "/albums");
    let request = match asset_id {
        Some(id) => request.query(&[("assetId", id)]),
        None => request,
    };
    let albums: Vec<ServerAlbum> = online
        .client
        .json(request, "albums")
        .await
        .map_err(request_error)?;
    active_session(&scope)?;
    let mut albums = albums
        .into_iter()
        .map(|item| {
            let editable = item.owner_id.as_deref() == Some(&online.user_id)
                || item.album_users.iter().any(|entry| {
                    entry.user.id == online.user_id.as_ref()
                        && matches!(entry.role.as_str(), "owner" | "editor")
                });
            MobileAlbum {
                album: item.album,
                editable,
            }
        })
        .collect::<Vec<_>>();
    albums.sort_by_cached_key(|item| item.album.album_name.to_lowercase());
    Ok(albums)
}

#[derive(Deserialize)]
struct Change {
    id: String,
    success: bool,
    error: Option<String>,
}

fn action_error(error: String) -> &'static str {
    let unreachable = error.starts_with("Immich is not reachable");
    match request_error(error) {
        "offline" if !unreachable => "changed",
        reason => reason,
    }
}

#[tauri::command]
pub async fn mobile_immich_membership(
    scope: String,
    album_id: String,
    asset_id: String,
    member: bool,
) -> Result<bool, &'static str> {
    if !is_asset_id(&album_id) || !is_asset_id(&asset_id) {
        return Err("invalid");
    }
    let client = active_session(&scope)?.ok_or("offline")?;
    let method = if member { Method::PUT } else { Method::DELETE };
    let request = client
        .request(method, &format!("/albums/{album_id}/assets"))
        .json(&serde_json::json!({ "ids": [asset_id] }));
    let results: Vec<Change> = client
        .json(request, "album membership")
        .await
        .map_err(action_error)?;
    active_session(&scope)?;
    // Immich may return HTTP 200 with a per-asset error. Replaying a write
    // whose response was lost must also succeed when already at the target.
    let change = results
        .iter()
        .find(|item| item.id == asset_id)
        .ok_or("changed")?;
    match (member, change.success, change.error.as_deref()) {
        (_, true, _) | (true, _, Some("duplicate")) | (false, _, Some("not_found")) => Ok(member),
        (_, _, Some("no_permission")) => Err("forbidden"),
        _ => Err("changed"),
    }
}

#[tauri::command]
pub async fn mobile_immich_create_album(
    scope: String,
    name: String,
) -> Result<MobileAlbum, &'static str> {
    let name = name.trim();
    if name.is_empty() {
        return Err("invalid");
    }
    let client = active_session(&scope)?.ok_or("offline")?;
    // The create response does not report failures for individual assets.
    // Assign each asset through the same command as for existing albums.
    let album = client.create_album(name).await.map_err(action_error)?;
    active_session(&scope)?;
    if !is_asset_id(&album.id) {
        return Err("changed");
    }
    Ok(MobileAlbum {
        album,
        editable: true,
    })
}
