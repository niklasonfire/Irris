use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{
    Manager, State, Wry,
    plugin::{Builder, PluginHandle, TauriPlugin},
};

pub struct Updates(PluginHandle<Wry>);

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new("updates")
        .setup(|app, api| {
            app.manage(Updates(api.register_android_plugin(
                "io.github.CyberTimon.RapidRAW",
                "UpdatesPlugin",
            )?));
            Ok(())
        })
        .build()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Check,
    Download,
    Progress,
    Cancel,
    Install,
}

#[tauri::command]
pub async fn mobile_update(
    updates: State<'_, Updates>,
    action: Action,
    code: Option<u32>,
) -> Result<Value, ()> {
    let command = match action {
        Action::Check => "checkReleases",
        Action::Download => "download",
        Action::Progress => "progress",
        Action::Cancel => "cancel",
        Action::Install => "install",
    };
    updates
        .inner()
        .0
        .run_mobile_plugin_async(command, json!({"code": code}))
        .await
        .map_err(|_| ())
}
