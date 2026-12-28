use crate::library::file_ops::write_file_atomic;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::fmt::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, OnceLock};

const LIMIT: usize = 48 * 1024;
static PATH: OnceLock<PathBuf> = OnceLock::new();
static GPU: OnceLock<String> = OnceLock::new();
static REPORT: Mutex<Report> = Mutex::new(Report {
    enabled: false,
    text: String::new(),
});

#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Report {
    enabled: bool,
    text: String,
}

pub fn init(dir: &Path) {
    let path = dir.join("mobile-render.json");
    if let Ok(bytes) = std::fs::read(&path)
        && let Ok(saved) = serde_json::from_slice::<Report>(&bytes)
    {
        *REPORT.lock().unwrap_or_else(|e| e.into_inner()) = saved;
    }
    let _ = PATH.set(path);
}

pub fn adapter(info: &wgpu::AdapterInfo, limits: &wgpu::Limits) {
    let _ = GPU.set(format!(
        "{} {:?}, {} {}, texture2d={} storage={} buffer={} workgroup={} shared={}",
        info.name,
        info.backend,
        info.driver,
        info.driver_info,
        limits.max_texture_dimension_2d,
        limits.max_storage_buffer_binding_size,
        limits.max_buffer_size,
        limits.max_compute_invocations_per_workgroup,
        limits.max_compute_workgroup_storage_size
    ));
}

fn filtered(detail: &str) -> String {
    static PRIVATE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r#"(?i)(?:https?|content|file)://[^\s"']+|(?:[a-z]:)?/(?:data|storage|sdcard|home|mnt|tmp|users)/[^\n"']*|(?:authorization|x-api-key|api[_-]?key|bearer|password|token)\b[^\n]*"#,
    ).unwrap()
    });
    PRIVATE
        .replace_all(&detail[..detail.floor_char_boundary(6144)], "[…]")
        .into_owned()
}

impl Report {
    fn persist(&self) -> Result<(), ()> {
        write_file_atomic(
            PATH.get().ok_or(())?,
            &serde_json::to_vec(self).map_err(|_| ())?,
        )
        .map_err(|_| ())
    }

    fn append(&mut self, detail: &str) {
        let _ = writeln!(
            self.text,
            "{} {}",
            chrono::Utc::now().format("%Y-%m-%d %H:%M:%S%.3fZ"),
            filtered(detail)
        );
        if self.text.len() > LIMIT {
            let at = self.text.ceil_char_boundary(self.text.len() - LIMIT);
            let start = self.text[at..].find('\n').map_or(at, |i| at + i + 1);
            self.text.drain(..start);
        }
    }
}

pub fn note(detail: impl FnOnce() -> String) {
    let Ok(mut report) = REPORT.try_lock() else {
        return;
    };
    if report.enabled {
        report.append(&detail());
        let _ = report.persist();
    }
}

#[tauri::command]
pub fn mobile_render_log(enabled: Option<bool>, clear: Option<bool>) -> Result<Report, ()> {
    let mut report = REPORT.lock().unwrap_or_else(|e| e.into_inner());
    if enabled.is_some() || clear == Some(true) {
        let mut next = report.clone();
        if let Some(enabled) = enabled {
            next.enabled = enabled;
        }
        if clear == Some(true) {
            next.text.clear();
        }
        next.persist()?;
        *report = next;
    }
    Ok(report.clone())
}

#[tauri::command]
pub fn mobile_render_error(detail: String) {
    note(|| {
        format!(
            "{} · GPU {}\n{}",
            crate::render::gpu::fallback::app_version(),
            GPU.get().map_or("?", String::as_str),
            detail
        )
    });
}
