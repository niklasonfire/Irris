use super::{
    MIN_VERSION,
    client::{Asset, ImmichClient, is_asset_id},
    secrets::store::with_entry,
};
use crate::{
    app::storage,
    library::{file_ops::write_file_atomic, thumbnails::resolve_thumbnail_cache_dir},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, RwLock},
};
use tauri::{AppHandle, ipc::Response};
use tokio::sync::{Mutex, Semaphore, oneshot};

pub mod albums;
pub mod archive;
pub mod edits;
pub mod gallery;
pub mod idle;
pub mod oauth;
pub mod offline;
pub mod save;
pub mod timeline;
pub mod transfers;

pub(super) use gallery::library_file;

const PROFILE: &str = "mobile-session-v1";
const STORAGE: &str = "storage";
static CONNECT: Mutex<()> = Mutex::const_new(());
static ACTIVE: RwLock<Option<Session>> = RwLock::new(None);
static UPLOAD: Mutex<()> = Mutex::const_new(());
static DOWNLOADS: Semaphore = Semaphore::const_new(4);

struct Session {
    app: AppHandle,
    id: String,
    scope: String,
    online: Option<Connection>,
}

#[derive(Clone)]
struct Connection {
    session_id: String,
    client: Arc<ImmichClient>,
    user_id: Arc<str>,
    patch_assets: bool,
}

#[derive(Serialize, Deserialize)]
struct Credentials {
    server_url: String,
    token: String,
    account: Option<Account>,
}

impl Credentials {
    fn save(&self) -> Result<(), &'static str> {
        Self::store(Some(self))
    }

    fn store(profile: Option<&Self>) -> Result<(), &'static str> {
        let data = serde_json::to_string(&profile).map_err(|_| STORAGE)?;
        match with_entry(PROFILE, move |entry| {
            entry.set_password(&data)?;
            Ok(entry.get_password()? == data)
        }) {
            Some(Ok(true)) => Ok(()),
            _ => Err(STORAGE),
        }
    }

    fn load() -> Result<Option<Self>, &'static str> {
        match with_entry(PROFILE, |entry| entry.get_password()) {
            Some(Ok(data)) => serde_json::from_str(&data).map_err(|_| STORAGE),
            Some(Err(keyring_core::Error::NoEntry)) => Ok(None),
            _ => Err(STORAGE),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Removal {
    scope: String,
    session_id: String,
    projects: Vec<edits::conflict::Project>,
}

impl Removal {
    fn check(&self, app: &AppHandle) -> Result<(), &'static str> {
        blake3::Hash::from_hex(&self.scope).map_err(|_| "invalid")?;
        if session_id(&self.scope)? != self.session_id
            || edits::conflict::projects(app, &self.scope, None)? != self.projects
        {
            return Err("changed");
        }
        Ok(())
    }

    fn remove(&self, app: &AppHandle) -> Result<(), &'static str> {
        self.check(app)?;
        let originals = edits::root(app, &self.scope)?;
        let thumbnails = resolve_thumbnail_cache_dir(app).map_err(|_| STORAGE)?;
        let prefix = format!("mobile_{}_", self.scope);
        let mut db = timeline::index(app)?;
        // CONNECT guards account replacement. Hold the session write lock
        // through cache deletion so late thumbnail replies cannot repopulate it.
        let mut active = ACTIVE.write().unwrap();
        for entry in thumbnails.read_dir().map_err(|_| STORAGE)? {
            let entry = entry.map_err(|_| STORAGE)?;
            if entry.file_name().to_string_lossy().starts_with(&prefix) {
                match std::fs::remove_file(entry.path()) {
                    Ok(()) => (),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                    Err(_) => return Err(STORAGE),
                }
            }
        }
        if originals.try_exists().map_err(|_| STORAGE)? {
            std::fs::remove_dir_all(originals).map_err(|_| STORAGE)?;
        }
        timeline::scan::remove_account(&mut db, &self.scope)?;
        idle::invalidate();
        Credentials::store(None)?;
        *active = None;
        Ok(())
    }
}

#[tauri::command]
pub async fn mobile_immich_logout(
    app_handle: AppHandle,
    removal: Option<Removal>,
) -> Result<(), &'static str> {
    let _guard = CONNECT.lock().await;
    let credentials = Credentials::load()?;
    if let Some(review) = &removal {
        review.check(&app_handle)?;
    }
    transfers::transfer_session(&app_handle, None).await?;
    if let Some(review) = removal {
        let _scan = timeline::SCAN.lock().await;
        review.remove(&app_handle)?;
    } else {
        Credentials::store(None)?;
        *ACTIVE.write().unwrap() = None;
    }
    if let Some(saved) = credentials {
        if let Ok(client) = ImmichClient::new(&saved.server_url, &saved.token) {
            // Invalidate only this installation's session. Local logout also works offline.
            let _ = client
                .request(reqwest::Method::POST, "/auth/logout")
                .timeout(std::time::Duration::from_secs(5))
                .send()
                .await;
        }
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Features {
    password_login: bool,
    oauth: bool,
}

fn server(address: &str) -> Result<String, &'static str> {
    let url = reqwest::Url::parse(address.trim()).map_err(|_| "offline")?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("offline");
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

#[tauri::command]
pub async fn mobile_immich_features(server_url: String) -> Result<Features, &'static str> {
    let client = ImmichClient::new(&server(&server_url)?, "").map_err(request_error)?;
    client
        .json(
            client.request(reqwest::Method::GET, "/server/features"),
            "features",
        )
        .await
        .map_err(request_error)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Login {
    access_token: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    server_url: String,
    cached: Option<Timeline>,
}

#[tauri::command]
pub async fn mobile_immich_profile(app_handle: AppHandle) -> Result<Option<Profile>, &'static str> {
    let _guard = CONNECT.lock().await;
    let Some(credentials) = Credentials::load()? else {
        return Ok(None);
    };
    let server_url = credentials.server_url;
    // A missing or unreadable cache must not prevent a fresh connection.
    let cached = credentials.account.and_then(|account| {
        let page = timeline::cached_page(&app_handle, &account.scope, None, 1).ok()?;
        *ACTIVE.write().unwrap() = Some(Session {
            app: app_handle.clone(),
            id: account.session_id.clone(),
            scope: account.scope.clone(),
            online: None,
        });
        Some(Timeline {
            server_url: server_url.clone(),
            account,
            page,
            offline: true,
            connection_error: None,
        })
    });
    Ok(Some(Profile { server_url, cached }))
}

pub use timeline::Photo;

impl Connection {
    fn photo(&self, item: Asset) -> Photo {
        // Only offer an offline change for an asset known to be ours.
        let owned = item.owner_id == self.user_id.as_ref();
        Photo {
            favorite: item.is_favorite.filter(|_| owned),
            rating: asset_rating(&item).filter(|_| owned),
            archived: archive::status(self, &item.id, &item).ok(),
            ..Photo::from(item)
        }
    }
}

impl From<Asset> for Photo {
    fn from(item: Asset) -> Self {
        Self {
            archived: None,
            favorite: None,
            rating: None,
            checksum: gallery::checksum(&item),
            id: item.id,
            original_file_name: item.original_file_name,
            file_created_at: item.file_created_at,
            width: item.width,
            height: item.height,
            version: format!(
                "{}:{}",
                item.updated_at
                    .or(item.checksum)
                    .or(item.file_modified_at)
                    .unwrap_or_default(),
                item.thumbhash.as_deref().unwrap_or_default(),
            ),
            thumbhash: item.thumbhash,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Timeline {
    server_url: String,
    #[serde(flatten)]
    account: Account,
    #[serde(flatten)]
    page: timeline::Page,
    offline: bool,
    connection_error: Option<&'static str>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Account {
    session_id: String,
    user_id: String,
    user_name: String,
    version: String,
    scope: String,
}

fn request_error(error: String) -> &'static str {
    match error
        .split_once(" (HTTP ")
        .and_then(|(_, status)| status.split_once(')'))
        .map(|(code, _)| code)
    {
        Some("401") => "unauthorized",
        Some("403") => "forbidden",
        // Deleted or unrenderable photos should not block later timeline pages.
        Some("400" | "404" | "410" | "422") if error.starts_with("Immich rejected thumbnail ") => {
            "missing"
        }
        _ => "offline",
    }
}

#[tauri::command]
pub async fn mobile_immich_connect(
    app_handle: AppHandle,
    server_url: String,
    expected_scope: Option<String>,
    email: Option<String>,
    password: Option<String>,
    oauth_attempt: Option<String>,
    restoring: bool,
) -> Result<Timeline, &'static str> {
    let _guard = CONNECT.lock().await;
    let server_url = server(&server_url)?;
    let mut credentials = if restoring {
        Credentials::load()?
            .filter(|c| c.server_url == server_url)
            .ok_or("unauthorized")?
    } else if let Some(attempt) = oauth_attempt {
        oauth::finish(server_url, attempt, &expected_scope).await?
    } else {
        if !mobile_immich_features(server_url.clone())
            .await?
            .password_login
        {
            return Err("forbidden");
        }
        let client = ImmichClient::new(&server_url, "").map_err(request_error)?;
        let email = email.ok_or("unauthorized")?;
        let password = password.ok_or("unauthorized")?;
        let login: Login = client
            .json(
                client
                    .request(reqwest::Method::POST, "/auth/login")
                    .header("User-Agent", "Irris/Android")
                    .json(&json!({"email": email, "password": password})),
                "login",
            )
            .await
            .map_err(request_error)?;
        if login.access_token.is_empty() {
            return Err("unauthorized");
        }
        Credentials {
            server_url,
            token: login.access_token,
            account: None,
        }
    };
    let client = Arc::new(
        ImmichClient::new(&credentials.server_url, &credentials.token).map_err(request_error)?,
    );
    let session_id = credentials
        .account
        .as_ref()
        .map(|a| a.session_id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let mut connection_error = None;
    let (account, page, online) =
        match connect(&app_handle, &credentials.server_url, &client, &session_id).await {
            Ok((account, page, connection)) => {
                if expected_scope
                    .as_ref()
                    .is_some_and(|scope| scope != &account.scope)
                    || credentials
                        .account
                        .as_ref()
                        .is_some_and(|old| old.scope != account.scope)
                {
                    return Err("unauthorized");
                }
                transfers::transfer_session(
                    &app_handle,
                    Some(transfers::TransferSession {
                        server: &credentials.server_url,
                        token: &credentials.token,
                        user: &account.user_id,
                        scope: &account.scope,
                    }),
                )
                .await?;
                if credentials.account.as_ref() != Some(&account) {
                    credentials.account = Some(account.clone());
                    if let Err(error) = credentials.save() {
                        let _ = transfers::transfer_session(&app_handle, None).await;
                        return Err(error);
                    }
                }
                (account, page, Some(connection))
            }
            Err(error @ ("offline" | "unauthorized" | "forbidden")) if restoring => {
                if error != "offline" {
                    transfers::transfer_session(&app_handle, None).await?;
                    connection_error = Some(error);
                }
                let account = credentials.account.ok_or(error)?;
                let page = timeline::cached_page(&app_handle, &account.scope, None, 1)?;
                (account, page, None)
            }
            Err(error) => return Err(error),
        };
    let offline = online.is_none();
    *ACTIVE.write().unwrap() = Some(Session {
        app: app_handle.clone(),
        id: account.session_id.clone(),
        scope: account.scope.clone(),
        online,
    });
    Ok(Timeline {
        server_url: credentials.server_url,
        account,
        page,
        offline,
        connection_error,
    })
}

async fn connect(
    app: &AppHandle,
    server_url: &str,
    client: &Arc<ImmichClient>,
    session_id: &str,
) -> Result<(Account, timeline::Page, Connection), &'static str> {
    let version = client.version_numbers().await.map_err(request_error)?;
    if version < MIN_VERSION {
        return Err("version");
    }
    let user = client.me().await.map_err(request_error)?;
    if user.id.trim().is_empty() {
        return Err("unauthorized");
    }
    let scope = blake3::hash(format!("session-v1\0{}\0{}", server_url, user.id).as_bytes())
        .to_hex()
        .to_string();
    let online = Connection {
        session_id: session_id.to_owned(),
        client: client.clone(),
        user_id: user.id.clone().into(),
        // Immich added PATCH for asset updates in v3.
        patch_assets: version.0 >= 3,
    };
    let page = timeline::cached_page(app, &scope, None, 1)?;
    Ok((
        Account {
            session_id: session_id.to_owned(),
            user_id: user.id,
            scope,
            version: format!("{}.{}.{}", version.0, version.1, version.2),
            user_name: user.name,
        },
        page,
        online,
    ))
}

static REQUESTS: LazyLock<Mutex<HashMap<String, oneshot::Sender<()>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[tauri::command]
pub async fn mobile_immich_cancel(request_id: String) {
    if let Some(cancel) = REQUESTS.lock().await.remove(&request_id) {
        let _ = cancel.send(());
    }
}

pub(super) async fn expire_session(client: &ImmichClient) {
    use tauri::Emitter;
    let matches = |session: &Session| {
        session
            .online
            .as_ref()
            .is_some_and(|active| std::ptr::eq(active.client.as_ref(), client))
    };
    if !ACTIVE.read().unwrap().as_ref().is_some_and(matches) {
        return;
    }
    let _guard = CONNECT.lock().await;
    let (app, id) = {
        let mut active = ACTIVE.write().unwrap();
        let Some(session) = active.as_mut().filter(|s| matches(s)) else {
            return;
        };
        session.online = None;
        (session.app.clone(), session.id.clone())
    };
    let _ = transfers::transfer_session(&app, None).await;
    let _ = app.emit("immich-expired", id);
}

fn session_id(scope: &str) -> Result<String, &'static str> {
    ACTIVE
        .read()
        .unwrap()
        .as_ref()
        .filter(|s| s.scope == scope)
        .map(|s| s.id.clone())
        .ok_or("unauthorized")
}

fn connection(scope: &str) -> Result<Option<Connection>, &'static str> {
    ACTIVE
        .read()
        .unwrap()
        .as_ref()
        .filter(|session| session.scope == scope)
        .map(|session| session.online.clone())
        .ok_or("unauthorized")
}

fn active_session(scope: &str) -> Result<Option<Arc<ImmichClient>>, &'static str> {
    Ok(connection(scope)?.map(|online| online.client))
}

fn action_error(error: String) -> &'static str {
    let unreachable = error.starts_with("Immich is not reachable");
    match request_error(error) {
        "offline" if !unreachable => "changed",
        reason => reason,
    }
}

impl Connection {
    fn ensure_current(&self, scope: &str) -> Result<(), &'static str> {
        if active_session(scope)?.is_some_and(|session| Arc::ptr_eq(&session, &self.client)) {
            Ok(())
        } else {
            Err("offline")
        }
    }

    fn check_asset(&self, id: &str, asset: &Asset) -> Result<(), &'static str> {
        if asset.id != id || asset.kind != "IMAGE" || asset.is_trashed {
            return Err("changed");
        }
        if asset.owner_id != self.user_id.as_ref() {
            return Err("not-owned");
        }
        Ok(())
    }
}

// Recheck ownership, availability and the current value on every replay.
async fn photo_property<T: Copy + Eq>(
    scope: &str,
    id: &str,
    value: Option<T>,
    previous: Option<T>,
    checksum: Option<String>,
    read: fn(&Asset) -> Option<T>,
    fields: fn(T, bool) -> Value,
) -> Result<(T, Photo), &'static str> {
    if !is_asset_id(id) {
        return Err("changed");
    }
    let online = connection(scope)?.ok_or("offline")?;
    let status = |asset: Asset| -> Result<_, &'static str> {
        online.check_asset(id, &asset)?;
        if checksum.is_some() && gallery::checksum(&asset) != checksum {
            return Err("changed");
        }
        Ok((read(&asset).ok_or("changed")?, online.photo(asset)))
    };
    let current = status(online.client.asset(id).await.map_err(action_error)?)?;
    let Some(value) = value.filter(|value| *value != current.0) else {
        return Ok(current);
    };
    if previous.is_some_and(|expected| expected != current.0) {
        return Err("conflict");
    }
    online.ensure_current(scope)?;
    let patch = online.patch_assets;
    status(
        online
            .client
            .update_asset(id, fields(value, patch), patch)
            .await
            .map_err(action_error)?,
    )
}

#[tauri::command]
pub async fn mobile_immich_favorite(
    app_handle: AppHandle,
    scope: String,
    asset_id: String,
    favorite: Option<bool>,
    previous: Option<bool>,
    checksum: Option<String>,
) -> Result<bool, &'static str> {
    let (value, photo) = photo_property(
        &scope,
        &asset_id,
        favorite,
        previous,
        checksum,
        |asset| asset.is_favorite,
        |value, _| json!({"isFavorite": value}),
    )
    .await?;
    if favorite.is_some() {
        timeline::favorite_changed(&app_handle, &scope, photo).await?;
    }
    Ok(value)
}

// Zero denotes an explicitly unrated photo in the local queue. A missing EXIF
// record is unknown and cannot supply an offline value for Undo.
fn asset_rating(asset: &Asset) -> Option<i32> {
    let rating = asset.exif_info.as_ref()?.rating.unwrap_or(0);
    (-1..=5).contains(&rating).then_some(rating)
}

#[tauri::command]
pub async fn mobile_immich_rating(
    scope: String,
    asset_id: String,
    rating: Option<i32>,
    previous: Option<i32>,
    checksum: Option<String>,
) -> Result<i32, &'static str> {
    if rating.is_some_and(|value| !(-1..=5).contains(&value)) {
        return Err("changed");
    }
    photo_property(
        &scope,
        &asset_id,
        rating,
        previous,
        checksum,
        asset_rating,
        |value, patch| {
            // Immich 2.x accepts zero. Starting with v3 the reset value is null.
            json!({"rating": (!patch || value != 0).then_some(value)})
        },
    )
    .await
    .map(|(rating, _)| rating)
}

#[tauri::command]
pub async fn mobile_immich_thumbnail(
    app_handle: AppHandle,
    scope: String,
    asset_id: String,
    version: String,
    request_id: String,
    preview: bool,
    person: Option<bool>,
    idle: Option<bool>,
    refresh: Option<bool>,
) -> Result<Response, &'static str> {
    if !is_asset_id(&asset_id) {
        return Err("invalid");
    }
    let client = active_session(&scope)?;
    let size = if person.unwrap_or_default() {
        "person"
    } else if preview {
        "preview"
    } else {
        "thumbnail"
    };
    let idle = idle.unwrap_or(false);
    if idle && size != "thumbnail" {
        return Err("invalid");
    }
    let refresh = size == "preview" && refresh.unwrap_or(false);
    let (cancel, canceled) = oneshot::channel();
    REQUESTS.lock().await.insert(request_id.clone(), cancel);
    let result = tokio::select! {
        _ = canceled => Err("canceled"),
        result = cached_image(&app_handle, client.as_deref(), &scope, &asset_id, &version, size, idle, refresh) => result,
    };
    REQUESTS.lock().await.remove(&request_id);
    active_session(&scope)?;
    result.map(Response::new)
}

async fn cached_image(
    app: &AppHandle,
    client: Option<&ImmichClient>,
    scope: &str,
    asset_id: &str,
    version: &str,
    size: &str,
    idle: bool,
    refresh: bool,
) -> Result<Vec<u8>, &'static str> {
    let path = resolve_thumbnail_cache_dir(app).ok().map(|directory| {
        let key = blake3::hash(format!("{scope}\0{asset_id}\0{version}\0{size}").as_bytes());
        directory.join(format!("mobile_{scope}_{key}"))
    });
    if idle {
        let file = path.as_ref().ok_or(STORAGE)?;
        if tokio::fs::metadata(file)
            .await
            .is_ok_and(|meta| meta.len() > 0)
        {
            return Ok(Vec::new());
        }
    } else if !refresh
        && let Some(file) = &path
        && let Ok(bytes) = tokio::fs::read(file).await
        && !bytes.is_empty()
    {
        storage::mark_used(file);
        return Ok(bytes);
    }
    if !refresh
        && size != "person"
        && let Some(bytes) = offline::image(app, scope, asset_id, version, size, client.is_none())?
    {
        return Ok(if idle { Vec::new() } else { bytes });
    }
    let client = client.ok_or("offline")?;
    let owner = active_session(scope)?.ok_or("offline")?;
    if !std::ptr::eq(owner.as_ref(), client) {
        return Err("unauthorized");
    }
    let _permit = DOWNLOADS.acquire().await.map_err(|_| "offline")?;
    if idle && (!idle::fits(scope, 1) || !idle::wifi(app).await) {
        return Err("paused");
    }
    let bytes = client
        .thumbnail(asset_id, size)
        .await
        .map_err(request_error)?;
    if bytes.is_empty() {
        return Err("missing");
    }
    let Some(file) = path else {
        return Ok(bytes);
    };
    let scope = scope.to_owned();
    tokio::task::spawn_blocking(move || {
        if idle && !idle::fits(&scope, bytes.len() as u64) {
            return Err("full");
        }
        let active = ACTIVE.read().unwrap();
        if !active.as_ref().and_then(|s| s.online.as_ref())
            .is_some_and(|online| Arc::ptr_eq(&online.client, &owner))
        {
            return Err("unauthorized");
        }
        if write_file_atomic(&file, &bytes).is_ok() {
            storage::record_thumbnail_write(bytes.len() as u64);
        } else if idle {
            return Err(STORAGE);
        }
        Ok(if idle { Vec::new() } else { bytes })
    })
    .await
    .map_err(|_| STORAGE)?
}
