//! The native executor has no WebView. Pass its session directly to Android,
//! never returning the token to the caller of a Tauri command.
use super::{AppHandle, STORAGE, Value, active_session, json};
use crate::platform::documents::Documents;
use tauri::Manager;

pub(super) async fn transfer_session(
    app: &AppHandle,
    credentials: Option<(&str, &str, &str, &str)>,
) -> Result<(), &'static str> {
    let binding = credentials.map(|(server, token, user, scope)| {
        json!({"server":server,"token":token,"user":user,"scope":scope})
    });
    app.state::<Documents>()
        .transfer(json!({"session":binding}))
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
