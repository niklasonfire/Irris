#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    rapidraw_core::run(tauri::generate_context!());
}
