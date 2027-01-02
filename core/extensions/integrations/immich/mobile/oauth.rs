use super::{Credentials, ImmichClient, Login, mobile_immich_features, request_error, server};
use crate::platform::documents::Documents;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Method, Url};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use tauri::State;
use tokio::sync::Mutex;
use uuid::Uuid;

const REDIRECT: &str = "io.github.cybertimon.rapidraw://oauth/callback";
const EXPIRES: Duration = Duration::from_secs(600);

// Keep the verifier and the returned code out of the webview. A browser
// response is not itself permission to change the current Immich session.
struct Attempt {
    id: String,
    server: String,
    expected_scope: Option<String>,
    started: Instant,
    callback: Option<Value>,
}

static PENDING: Mutex<Option<Attempt>> = Mutex::const_new(None);

fn parameter(url: &Url, key: &str) -> Option<String> {
    let mut values = url.query_pairs().filter(|(k, _)| k == key);
    let value = values.next()?.1.into_owned();
    (!value.is_empty() && values.next().is_none()).then_some(value)
}

#[tauri::command]
pub async fn mobile_immich_oauth_start(
    documents: State<'_, Documents>,
    server_url: String,
    expected_scope: Option<String>,
    attempt: String,
    cancel: bool,
) -> Result<bool, &'static str> {
    if cancel {
        {
            let mut pending = PENDING.lock().await;
            if pending.as_ref().is_some_and(|p| p.id == attempt) {
                *pending = None;
            }
        }
        let _ = documents
            .oauth(json!({"cancel":true,"attempt":attempt}))
            .await;
        return Ok(false);
    }
    let server = server(&server_url)?;
    *PENDING.lock().await = Some(Attempt {
        id: attempt.clone(),
        server: server.clone(),
        expected_scope,
        started: Instant::now(),
        callback: None,
    });
    if !mobile_immich_features(server.clone()).await?.oauth {
        return Err("forbidden");
    }
    let client = ImmichClient::new(&server, "").map_err(request_error)?;
    let state = Uuid::new_v4().to_string();
    let verifier = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let response: Value = client
        .json(
            client
                .request(Method::POST, "/oauth/authorize")
                .json(&json!({"redirectUri":REDIRECT,"state":state,"codeChallenge":challenge})),
            "oauth",
        )
        .await
        .map_err(request_error)?;
    let url = Url::parse(response["url"].as_str().ok_or("invalid")?).map_err(|_| "invalid")?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || parameter(&url, "state").as_deref() != Some(state.as_str())
    {
        return Err("invalid");
    }
    if !PENDING
        .lock()
        .await
        .as_ref()
        .is_some_and(|p| p.id == attempt)
    {
        return Ok(false);
    }
    let callback = documents
        .oauth(json!({"url":url.as_str(),"attempt":attempt,"state":state}))
        .await?;
    let Some(value) = callback else {
        return Ok(false);
    };
    let redirect = Url::parse(&value).map_err(|_| "invalid")?;
    if value.split_once('?').map(|(uri, _)| uri) != Some(REDIRECT)
        || redirect.fragment().is_some()
        || parameter(&redirect, "state").as_deref() != Some(state.as_str())
        || parameter(&redirect, "code").is_none()
        || parameter(&redirect, "error").is_some()
    {
        return Ok(false);
    }
    let mut pending = PENDING.lock().await;
    let Some(flow) = pending
        .as_mut()
        .filter(|p| p.id == attempt && p.started.elapsed() < EXPIRES)
    else {
        return Ok(false);
    };
    flow.callback = Some(json!({"url":value,"state":state,"codeVerifier":verifier}));
    Ok(true)
}

pub(super) async fn finish(
    server_url: String,
    attempt: String,
    expected_scope: &Option<String>,
) -> Result<Credentials, &'static str> {
    let flow = {
        let mut pending = PENDING.lock().await;
        if !pending.as_ref().is_some_and(|p| {
            p.id == attempt
                && p.server == server_url
                && &p.expected_scope == expected_scope
                && p.started.elapsed() < EXPIRES
        }) {
            return Err("unauthorized");
        }
        pending.take().ok_or("unauthorized")?
    };
    let client = ImmichClient::new(&server_url, "").map_err(request_error)?;
    let login: Login = client
        .json(
            client
                .request(Method::POST, "/oauth/callback")
                .header("User-Agent", "Irris/Android")
                .json(&flow.callback.ok_or("unauthorized")?),
            "oauth",
        )
        .await
        .map_err(request_error)?;
    if login.access_token.is_empty() {
        return Err("unauthorized");
    }
    Ok(Credentials {
        server_url,
        token: login.access_token,
        account: None,
    })
}
