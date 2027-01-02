//! The native executor has no WebView. Pass its session directly to Android,
//! never returning the token to the caller of a Tauri command.
use super::{AppHandle, STORAGE, Value, active_session, json};
use crate::platform::documents::Documents;
use tauri::Manager;

#[derive(serde::Serialize)]
pub(super) struct TransferSession<'a> {
    pub server: &'a str,
    pub token: &'a str,
    pub user: &'a str,
    pub scope: &'a str,
}

pub(super) async fn transfer_session(
    app: &AppHandle,
    credentials: Option<TransferSession<'_>>,
) -> Result<(), &'static str> {
    app.state::<Documents>()
        .transfer(json!({"session":credentials}))
        .await
        .map(|_| ())
        .map_err(|_| STORAGE)
}

#[tauri::command]
pub async fn mobile_transfer_jobs(
    app: AppHandle,
    scope: String,
    operation: Value,
) -> Result<Value, &'static str> {
    active_session(&scope)?;
    blake3::Hash::from_hex(&scope).map_err(|_| "invalid")?;
    let result = app
        .state::<Documents>()
        .transfer(json!({"scope":scope, "operation":operation}))
        .await
        .map_err(|_| STORAGE)?;
    active_session(&scope)?;
    Ok(result)
}
