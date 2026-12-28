use super::{lens_correction, lut_processing};
use crate::ai::{denoise, models::check_mobile_model, shake_reduction, upscale};
use crate::app::state::AppState;
use crate::platform::android::{
    is_android_content_uri, read_android_content_uri, resolve_android_content_uri_name,
};
use crate::render::adjustment_utils::is_tool_active;
use include_dir::{Dir, include_dir};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use tauri::{AppHandle, Manager};

static FILM: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/resources/film_luts");
static DATA: OnceLock<PathBuf> = OnceLock::new();

pub fn init(app: &AppHandle) -> anyhow::Result<()> {
    let dir = app.path().app_data_dir()?;
    let film = dir.join("film_luts");
    fs::create_dir_all(&film)?;
    for file in FILM.files() {
        let path = film.join(file.path());
        if fs::read(&path).ok().as_deref() != Some(file.contents()) {
            fs::write(path, file.contents())?;
        }
    }
    let _ = DATA.set(dir);
    Ok(())
}

pub fn film_dir() -> Option<PathBuf> {
    Some(DATA.get()?.join("film_luts"))
}

fn alias(dir: &Path, reference: &str) -> PathBuf {
    dir.join("lut-links")
        .join(blake3::hash(reference.as_bytes()).to_hex().as_str())
}

pub fn resolve_lut(reference: &str) -> Option<String> {
    let dir = DATA.get()?;
    let normalized = reference.replace('\\', "/");
    let path = Path::new(&normalized);
    let name = path.file_name()?;
    let parent = path.parent()?;
    let link = alias(dir, reference);
    let local = if let Ok(mapped) = fs::read_to_string(link) {
        dir.join("luts").join(Path::new(&mapped).file_name()?)
    } else if parent.file_name().is_some_and(|p| p == "film_luts") && FILM.get_file(name).is_some()
    {
        dir.join("film_luts").join(name)
    } else if parent == dir.join("luts")
        || (parent.ends_with(".lut_cache")
            && lut_processing::get_lut_cache_dir().ok().as_deref() == Some(parent))
    {
        path.to_owned()
    } else {
        return None;
    };
    local
        .is_file()
        .then(|| local.to_string_lossy().into_owned())
}

pub fn active_lut(adjustments: &Value) -> Option<&str> {
    adjustments["lutPath"].as_str().filter(|_| {
        is_tool_active(adjustments, "lut") && adjustments["lutIntensity"].as_f64() != Some(0.0)
    })
}

pub fn check_detail_models(adjustments: &Value) -> Result<(), String> {
    let Some(dir) = DATA.get() else {
        return Err("Missing data directory".into());
    };
    if shake_reduction::is_enabled(adjustments) {
        check_mobile_model(dir, "shake")?;
    }
    if denoise::is_enabled(adjustments)
        && denoise::DenoiseMethod::from_adjustments(adjustments) == denoise::DenoiseMethod::Nind
    {
        check_mobile_model(dir, "denoise")?;
    }
    if upscale::is_enabled(adjustments) {
        check_mobile_model(dir, "upscale")?;
    }
    Ok(())
}

pub fn fingerprint(path: &str, adjustments: &Value) -> Result<String, String> {
    check_detail_models(adjustments)?;
    let mut hash = blake3::Hasher::new();
    if let Some(reference) = active_lut(adjustments) {
        let local = resolve_lut(reference).ok_or(reference)?;
        let lut = lut_processing::parse_lut_file(&local).map_err(|_| reference)?;
        if lut.size < 2 || !lut.data.iter().all(|v| v.is_finite()) {
            return Err(reference.into());
        }
        hash.update(bytemuck::cast_slice(&lut.data));
    }
    let geo = crate::render::geometry::user_geometry_params(adjustments);
    if lens_correction::has_lens_selection(adjustments)
        && ((geo.lens_distortion_enabled && geo.lens_distortion_amount != 0.0)
            || (geo.lens_tca_enabled && geo.lens_tca_amount != 0.0)
            || (geo.lens_vignette_enabled && geo.lens_vignette_amount != 0.0))
    {
        if let Some(profile) = lens_correction::lens_profile(path, adjustments) {
            hash.update(&serde_json::to_vec(&profile).map_err(|e| e.to_string())?);
        } else if adjustments["lensCorrectionMode"] != "auto" {
            return Err(format!(
                "Lensfun · {} {}",
                adjustments["lensMaker"].as_str().unwrap_or_default(),
                adjustments["lensModel"].as_str().unwrap_or_default()
            ));
        }
    }
    if let Some(dir) = DATA.get() {
        crate::ai::jobs::check_mobile_masks(path, adjustments, dir)?;
        crate::effects::maps::check_mobile_maps(path, adjustments, dir, &mut hash)?;
    }
    Ok(hash.finalize().to_string())
}

#[tauri::command]
pub async fn mobile_check_resources(
    app: AppHandle,
    path: String,
    mut adjustments: Value,
    generate: Option<bool>,
) -> Result<Option<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Err(missing) = fingerprint(&path, &adjustments) else {
            return Ok(None);
        };
        if generate != Some(true)
            || !(missing.starts_with("Mask · ") || missing.starts_with("EffectMap · "))
        {
            return Err(missing);
        }
        crate::ai::jobs::resolve_detached(
            &app,
            &path,
            &mut adjustments,
            &std::sync::atomic::AtomicBool::new(false),
        )
        .map_err(|error| {
            crate::app::logging::mobile::note(|| error);
            missing
        })?;
        fingerprint(&path, &adjustments)?;
        Ok(Some(adjustments))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn import(uri: &str, reference: Option<&str>, lens: bool) -> anyhow::Result<()> {
    anyhow::ensure!(is_android_content_uri(uri));
    let dir = DATA
        .get()
        .ok_or_else(|| anyhow::anyhow!("Missing data directory"))?;
    let name = resolve_android_content_uri_name(uri).map_err(anyhow::Error::msg)?;
    let source = Path::new(&name);
    let ext = source
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let bytes = read_android_content_uri(uri).map_err(anyhow::Error::msg)?;
    if lens {
        anyhow::ensure!(ext == "xml");
        return lens_correction::import_profile(&dir.join("lens-profiles"), &bytes);
    }
    anyhow::ensure!(matches!(
        ext.as_str(),
        "cube" | "3dl" | "png" | "jpg" | "jpeg" | "tiff"
    ));
    let folder = lut_processing::get_luts_dir(dir)?;
    let file = tempfile::Builder::new()
        .suffix(&format!(".{ext}"))
        .tempfile_in(&folder)?;
    fs::write(file.path(), bytes)?;
    let lut = lut_processing::parse_lut_file(&file.path().to_string_lossy())?;
    anyhow::ensure!(lut.size >= 2 && lut.data.iter().all(|v| v.is_finite()));
    let stem = source.file_stem().and_then(|s| s.to_str()).unwrap_or("LUT");
    let dest = lut_processing::unique_destination(&folder, stem, &ext);
    file.persist_noclobber(&dest)?;
    if let Some(reference) = reference {
        fs::create_dir_all(dir.join("lut-links"))?;
        fs::write(
            alias(dir, reference),
            dest.file_name().unwrap().as_encoded_bytes(),
        )?;
    }
    Ok(())
}

#[tauri::command]
pub async fn mobile_import_resource(
    app: AppHandle,
    uri: String,
    reference: Option<String>,
    lens: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        import(&uri, reference.as_deref(), lens).map_err(|e| e.to_string())?;
        crate::render::cache_utils::clear_source_caches(&app.state::<AppState>());
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
