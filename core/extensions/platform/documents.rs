use super::android::{get_android_internal_library_root, resolve_android_content_uri_name};
use crate::decode::formats::{is_raw_file, is_supported_image_file};
use crate::metadata::sidecar::{ImageMetadata, get_primary_sidecar_path, parse_sidecar};
use serde_json::json;
use std::path::{Path, PathBuf};
use tauri::{
    Manager, State, Wry,
    plugin::{Builder, PluginHandle, TauriPlugin},
};
use uuid::Uuid;

pub struct Documents {
    handle: PluginHandle<Wry>,
}

impl Documents {
    pub(crate) async fn oauth(
        &self,
        args: serde_json::Value,
    ) -> Result<Option<String>, &'static str> {
        self.handle
            .run_mobile_plugin_async("oauthBrowser", args)
            .await
            .map_err(|_| "offline")
    }

    pub(crate) async fn transfer(&self, args: serde_json::Value) -> Result<serde_json::Value, String> {
        self.handle
            .run_mobile_plugin_async("transfer", args)
            .await
            .map_err(|e| e.to_string())
    }

    pub(crate) async fn copy_device(
        &self,
        path: &str,
        directory: &Path,
    ) -> Result<PathBuf, String> {
        self.copy_photo("copyDevice", path, directory, None).await
    }

    pub(crate) async fn source_checksum(&self, path: &str) -> Result<(String, u64), String> {
        #[derive(serde::Deserialize)]
        struct Digest {
            checksum: String,
            size: u64,
        }
        let result: Digest = self
            .handle
            .run_mobile_plugin_async("sourceChecksum", json!({"path":path}))
            .await
            .map_err(|e| e.to_string())?;
        Ok((result.checksum, result.size))
    }

    pub(crate) async fn copy_source(
        &self,
        path: &str,
        directory: &Path,
    ) -> Result<PathBuf, String> {
        self.copy_photo("copySource", path, directory, None).await
    }

    pub(crate) async fn stage_source(
        &self,
        path: &str,
        directory: &Path,
        required: u64,
    ) -> Result<PathBuf, String> {
        self.copy_photo("copySource", path, directory, Some(required))
            .await
    }

    async fn copy_photo(
        &self,
        command: &str,
        path: &str,
        directory: &Path,
        required: Option<u64>,
    ) -> Result<PathBuf, String> {
        let name: String = self
            .handle
            .run_mobile_plugin_async(
                command,
                json!({"path": path, "directory": directory, "required":required}),
            )
            .await
            .map_err(|e| e.to_string())?;
        if !valid_photo_name(&name) {
            return Err("Invalid device photo".into());
        }
        Ok(directory.join(name))
    }

    pub(crate) async fn unmetered_wifi(&self) -> bool {
        self.handle
            .run_mobile_plugin_async("unmeteredWifi", json!({}))
            .await
            .unwrap_or(false)
    }
}

// Keep source files out of the media library. A killed process may leave a
// session behind, so the first use in a new process clears this private cache.
pub(crate) fn source_cache(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    static INITIALIZE: std::sync::Once = std::sync::Once::new();
    let root = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("selection");
    INITIALIZE.call_once(|| {
        let _ = std::fs::remove_dir_all(&root);
    });
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    Ok(root)
}

#[tauri::command]
pub async fn mobile_device_sources(
    app: tauri::AppHandle,
    documents: State<'_, Documents>,
    paths: Vec<String>,
) -> Result<serde_json::Value, String> {
    let root = source_cache(&app)?;
    let staging = tempfile::tempdir_in(&root).map_err(|e| e.to_string())?;
    let token = Uuid::new_v4().to_string();
    let folder = root.join(&token);
    let mut files = Vec::new();
    for (index, path) in paths.iter().enumerate() {
        let child = index.to_string();
        let directory = staging.path().join(&child);
        std::fs::create_dir(&directory).map_err(|e| e.to_string())?;
        let file = documents.copy_device(path, &directory).await?;
        files.push(
            folder
                .join(child)
                .join(file.file_name().ok_or("Missing name")?),
        );
    }
    std::fs::rename(staging.path(), folder).map_err(|e| e.to_string())?;
    Ok(json!({"token":token, "paths":files}))
}

#[tauri::command]
pub async fn mobile_device_release(app: tauri::AppHandle, token: String) -> Result<(), String> {
    let token = Uuid::parse_str(&token).map_err(|e| e.to_string())?;
    std::fs::remove_dir_all(source_cache(&app)?.join(token.to_string())).map_err(|e| e.to_string())
}

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new("documents")
        .setup(|app, api| {
            app.manage(Documents {
                handle: api
                    .register_android_plugin("io.github.CyberTimon.RapidRAW", "DocumentsPlugin")?,
            });
            Ok(())
        })
        .build()
}

#[tauri::command]
pub async fn mobile_copy_log(documents: State<'_, Documents>, text: String) -> Result<(), ()> {
    documents
        .handle
        .run_mobile_plugin_async("copyLog", json!({"text":text}))
        .await
        .map_err(|_| ())
}

#[tauri::command]
pub async fn mobile_removable_cards(
    documents: State<'_, Documents>,
) -> Result<serde_json::Value, String> {
    documents
        .handle
        .run_mobile_plugin_async("removableCards", json!({}))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mobile_pick_upload_source(
    documents: State<'_, Documents>,
    volume: Option<String>,
) -> Result<Option<serde_json::Value>, String> {
    documents
        .handle
        .run_mobile_plugin_async(
            "pickUploadSource",
            json!({"volume": volume.unwrap_or_default()}),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mobile_upload_files(
    documents: State<'_, Documents>,
    tree: String,
    scan: String,
    next: bool,
    close: Option<bool>,
) -> Result<serde_json::Value, String> {
    let mut page: serde_json::Value = documents
        .handle
        .run_mobile_plugin_async(
            "uploadFiles",
            json!({"tree":tree, "scan":scan, "next":next, "close":close.unwrap_or(false)}),
        )
        .await
        .map_err(|e| e.to_string())?;
    page["files"]
        .as_array_mut()
        .ok_or("source")?
        .retain(|file| {
            let Some(name) = file["name"].as_str() else {
                return false;
            };
            is_supported_image_file(name)
                && !name.contains("?vc=")
                && (is_raw_file(name)
                    || name.to_ascii_lowercase().ends_with(".jpg")
                    || name.to_ascii_lowercase().ends_with(".jpeg"))
        });
    Ok(page)
}

#[tauri::command]
pub async fn mobile_source_thumbnail(
    app: tauri::AppHandle,
    documents: State<'_, Documents>,
    path: String,
) -> Result<String, String> {
    if let Ok(data) = documents
        .handle
        .run_mobile_plugin_async("sourceThumbnail", json!({"path":path}))
        .await
    {
        return Ok(data);
    }
    // Many camera providers do not implement Android thumbnails for RAWs.
    // Decode one file at a time in the private cache, outside the library.
    let scratch = tempfile::tempdir_in(source_cache(&app)?).map_err(|e| e.to_string())?;
    let photo = documents.copy_source(&path, scratch.path()).await?;
    tauri::async_runtime::spawn_blocking(move || {
        use crate::library::thumbnails::{generate_thumbnail_data, try_load_embedded_raw_preview};
        use base64::{Engine as _, engine::general_purpose::STANDARD};
        let _scratch = scratch;
        let preview = if let Some(preview) = is_raw_file(&photo)
            .then(|| try_load_embedded_raw_preview(&photo, 384))
            .flatten()
        {
            preview
        } else {
            generate_thumbnail_data(&photo.to_string_lossy(), None, None, &app)
                .map_err(|e| e.to_string())?
        };
        let mut bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 78)
            .encode_image(&preview.thumbnail(384, 384).to_rgb8())
            .map_err(|e| e.to_string())?;
        Ok(STANDARD.encode(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn mobile_pick_edit_folder(
    documents: State<'_, Documents>,
) -> Result<Option<Vec<serde_json::Value>>, String> {
    let names: Option<std::collections::BTreeMap<String, String>> = documents
        .handle
        .run_mobile_plugin_async("pickFolder", json!({}))
        .await
        .map_err(|e| e.to_string())?;
    Ok(names.map(|files| {
        files
            .iter()
            .filter(|(name, _)| valid_photo_name(name))
            .map(|(name, path)| json!({"name": name, "path":path, "sidecar": files.contains_key(&format!("{name}.rrdata"))}))
            .collect()
    }))
}

fn valid_photo_name(name: &str) -> bool {
    Path::new(name).file_name().and_then(|n| n.to_str()) == Some(name)
        && is_supported_image_file(name)
        && !name.contains("?vc=")
}

fn external_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("external-edits"))
}

// The editor sees a stable path so history, snapshots and the primary .rrdata
// use their usual layout. Only the current session has a copy of the original.
#[tauri::command]
pub async fn mobile_open_document(
    app: tauri::AppHandle,
    documents: State<'_, Documents>,
    name: Option<String>,
    path: Option<String>,
    device: Option<String>,
) -> Result<Option<serde_json::Value>, String> {
    let root = external_root(&app)?;
    let (name, uri) = match (&path, name, &device) {
        (Some(path), None, None) if Path::new(path).starts_with(&root) => {
            let name = Path::new(path)
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or("Missing name")?;
            (name.to_owned(), None)
        }
        (None, Some(name), _) => (name, None),
        (None, None, None) => {
            let picked: Option<String> = documents
                .handle
                .run_mobile_plugin_async("pickPhotos", json!({}))
                .await
                .map_err(|e| e.to_string())?;
            let Some(uri) = picked else {
                return Ok(None);
            };
            (resolve_android_content_uri_name(&uri)?, Some(uri))
        }
        _ => return Err("Invalid selection".into()),
    };
    if !valid_photo_name(&name) {
        return Err("Invalid photo".into());
    }
    let scratch = root.join(".opening");
    static INITIALIZE: std::sync::Once = std::sync::Once::new();
    INITIALIZE.call_once(|| {
        let _ = std::fs::remove_dir_all(&scratch);
    });
    std::fs::create_dir_all(&scratch).map_err(|e| e.to_string())?;
    let staging = tempfile::tempdir_in(scratch).map_err(|e| e.to_string())?;
    let file = staging.path().join(name);
    let mut args: serde_json::Value = documents
        .handle
        .run_mobile_plugin_async(
            "copyPhoto",
            json!({"file": file, "uri": uri, "reopen": path, "device": device}),
        )
        .await
        .map_err(|e| e.to_string())?;
    let checksum = args["checksum"].as_str().ok_or("Missing checksum")?;
    if checksum.len() != 40 || !checksum.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid checksum".into());
    }
    // Distinct Android documents may have identical bytes and names but
    // independent sidecars. Keep the content check when reopening a document.
    let document = args["document"].as_str().ok_or("Missing document")?;
    let key = blake3::hash(format!("{document}\0{checksum}").as_bytes());
    let destination = root
        .join(key.to_string())
        .join(file.file_name().ok_or("Missing name")?);
    if path
        .as_ref()
        .is_some_and(|source| Path::new(source) != destination)
    {
        return Err("Original changed".into());
    }
    let edits = get_primary_sidecar_path(&file);
    let valid = args["version"].is_null()
        || std::fs::read_to_string(edits)
            .ok()
            .and_then(|content| parse_sidecar(&content))
            .is_some();
    let token = Uuid::new_v4().to_string();
    args["path"] = json!(destination);
    args["file"] = json!(file);
    args["token"] = json!(token);
    args["valid"] = json!(valid);
    let marker = device.as_ref().map(|path| format!("{path}\n{}", args["checksum"].as_str().unwrap_or_default()));
    let mut opened: serde_json::Value = documents
        .handle
        .run_mobile_plugin_async("openDocument", args)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(marker) = marker {
        let _ = std::fs::write(destination.with_file_name(".device-original"), marker);
    }
    opened["path"] = json!(destination);
    opened["token"] = json!(token);
    Ok(Some(opened))
}

#[tauri::command]
pub async fn mobile_close_document(
    documents: State<'_, Documents>,
    token: String,
) -> Result<(), String> {
    documents
        .handle
        .run_mobile_plugin_async("closeDocument", json!({"token":token}))
        .await
        .map_err(|e| e.to_string())
}

async fn access(
    app: &tauri::AppHandle,
    documents: &Documents,
    path: String,
    operation: &str,
) -> Result<Option<bool>, String> {
    let source = Path::new(&path).canonicalize().map_err(|e| e.to_string())?;
    if !source.is_file()
        || !is_supported_image_file(&source)
        // Android may expose the app directory under /data/data and
        // /data/user/0. Compare both sides of each boundary in canonical form.
        || ![external_root(app), get_android_internal_library_root()]
            .into_iter()
            .flatten()
            .filter_map(|root| root.canonicalize().ok())
            .any(|root| source.starts_with(root))
    {
        return Err("Invalid photo".into());
    }
    let empty = serde_json::to_string(&ImageMetadata::default()).map_err(|e| e.to_string())?;
    documents
        .handle
        .run_mobile_plugin_async(operation, json!({"path":path,"empty":empty}))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mobile_document_status(
    app: tauri::AppHandle,
    documents: State<'_, Documents>,
    path: String,
    persist: bool,
) -> Result<Option<bool>, String> {
    access(
        &app,
        &documents,
        path,
        if persist { "persist" } else { "status" },
    )
    .await
}

#[tauri::command]
pub async fn mobile_export_pair(
    app: tauri::AppHandle,
    documents: State<'_, Documents>,
    path: String,
) -> Result<Option<bool>, String> {
    access(&app, &documents, path, "exportPair").await
}

#[tauri::command]
pub async fn mobile_output(
    app: tauri::AppHandle,
    documents: State<'_, Documents>,
    path: String,
    adjustments: serde_json::Value,
    share: bool,
    tiff: bool,
) -> Result<Option<bool>, String> {
    let file = crate::export::render_mobile(&app, path, adjustments, share, tiff && !share).await?;
    let result: Option<bool> = documents
        .handle
        .run_mobile_plugin_async(
            if share { "shareImage" } else { "exportImage" },
            json!({"file": file.to_string_lossy()}),
        )
        .await
        .map_err(|e| e.to_string())?;
    if share && result == Some(true) {
        file.keep().map_err(|e| e.to_string())?;
    }
    Ok(result)
}

#[tauri::command]
pub async fn mobile_device_albums(
    documents: State<'_, Documents>,
    albums: Vec<String>,
    request: bool,
    original: Option<bool>,
) -> Result<serde_json::Value, String> {
    documents
        .handle
        .run_mobile_plugin_async(
            "deviceAlbums",
            json!({"albums": albums, "request": request, "original": original.unwrap_or(false)}),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mobile_device_image(
    documents: State<'_, Documents>,
    id: String,
    preview: bool,
    detail: Option<bool>,
) -> Result<String, String> {
    documents
        .handle
        .run_mobile_plugin_async(
            "deviceImage",
            json!({"id": id, "preview": preview, "detail": detail.unwrap_or(false)}),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mobile_device_checksums(
    documents: State<'_, Documents>,
    ids: Vec<String>,
    versions: Vec<String>,
) -> Result<std::collections::HashMap<String, String>, String> {
    documents
        .handle
        .run_mobile_plugin_async("deviceChecksums", json!({"ids": ids, "versions": versions}))
        .await
        .map_err(|e| e.to_string())
}
