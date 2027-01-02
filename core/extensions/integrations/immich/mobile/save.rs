use super::{
    super::{
        client::{Stack, is_asset_id},
        files, sync,
    },
    Asset, ImmichClient, Photo, STORAGE, UPLOAD, active_session,
    edits::{self, Original},
    request_error, timeline,
};
use crate::{
    adjustments::mobile_resources,
    export::{render_mobile, settings::ExportSettings},
    library::history::push_snapshot,
    metadata::{
        history,
        sidecar::{ImageMetadata, get_primary_sidecar_path, try_load, update_sidecar},
    },
};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, path::PathBuf};
use tauri::AppHandle;

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Serialize, Deserialize)]
pub struct Saved {
    #[serde(default, rename = "jobId", skip_serializing_if = "Option::is_none")]
    job_id: Option<String>,
    pub(super) cover: Photo,
    pub(super) members: Vec<String>,
    #[serde(default)]
    pub(super) checksums: Vec<String>,
}

#[derive(Deserialize, Serialize)]
struct Job {
    id: String,
    snapshot: String,
    fingerprint: String,
    key: String,
    settings: ExportSettings,
    checksum: String,
    output: Option<String>,
    ready: bool,
    linked: bool,
    members: Vec<String>,
}

fn index(app: &AppHandle) -> Result<Connection> {
    let db = timeline::index(app)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS mobile_versions (
        seq INTEGER PRIMARY KEY, scope TEXT NOT NULL, asset TEXT NOT NULL, job TEXT UNIQUE NOT NULL,
        state TEXT NOT NULL, done INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS pending_versions ON mobile_versions(scope,done,asset,seq);",
    )
    .map_err(|_| STORAGE)?;
    Ok(db)
}

fn pending(
    app: &AppHandle,
    scope: &str,
    original: &Original,
    data: &ImageMetadata,
) -> Result<Vec<Job>> {
    let db = index(app)?;
    let mut statement = db
        .prepare("SELECT state,done FROM mobile_versions WHERE scope=? AND asset=? ORDER BY seq")
        .map_err(|_| STORAGE)?;
    let rows = statement
        .query_map(params![scope, original.asset_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?))
        })
        .map_err(|_| STORAGE)?;
    let mut jobs = vec![];
    for row in rows {
        let (state, done) = row.map_err(|_| STORAGE)?;
        let job: Job = serde_json::from_str(&state).map_err(|_| STORAGE)?;
        if !job.ready && !data.snapshots.iter().any(|s| s.id == job.snapshot) {
            db.execute("DELETE FROM mobile_versions WHERE job=?", [&job.id])
                .map_err(|_| STORAGE)?;
            let _ = fs::remove_file(job.jpeg(original));
            continue;
        }
        job.validate(data, original)?;
        if !done {
            jobs.push(job)
        }
    }
    Ok(jobs)
}

fn metadata(original: &Original) -> Result<ImageMetadata> {
    try_load(&get_primary_sidecar_path(&original.path)).map_err(|_| STORAGE)
}

pub(super) fn linked_settings(
    data: &ImageMetadata,
    snapshot: &history::Snapshot,
    source: &str,
) -> Option<Value> {
    let link = snapshot.extra.get("immichOutput")?;
    if link["sourceId"] != source {
        return None;
    }
    let mut adjustments = history::snapshot_adjustments(data, &snapshot.id)?;
    adjustments.sort_all_objects();
    (link["fingerprint"] == sync::fingerprint(&adjustments)).then_some(adjustments)
}

fn visual_settings(value: &mut Value) {
    match value {
        Value::Array(values) => values.iter_mut().for_each(visual_settings),
        Value::Object(map) => {
            for field in ["name", "timestamp", "createdAt", "updatedAt", "snapshots"] {
                map.remove(field);
            }
            map.values_mut().for_each(visual_settings);
        }
        _ => {}
    }
}

impl Job {
    fn jpeg(&self, original: &Original) -> PathBuf {
        let dir = original.path.with_file_name(".mobile-outputs");
        let current = dir.join(format!("Irris-{}.jpg", self.id));
        // Pending offline jobs from earlier previews still point to the old filename.
        let legacy = dir.join(format!("RapidRAW-{}.jpg", self.id));
        if !current.exists() && legacy.is_file() {
            legacy
        } else {
            current
        }
    }

    fn store(&self, app: &AppHandle, scope: &str, original: &Original, done: bool) -> Result<()> {
        let state = serde_json::to_string(self).map_err(|_| STORAGE)?;
        index(app)?
            .execute(
                "INSERT INTO mobile_versions(scope,asset,job,state,done) VALUES (?,?,?,?,?)
            ON CONFLICT(job) DO UPDATE SET state=excluded.state,done=excluded.done",
                params![scope, original.asset_id, self.id, state, done],
            )
            .map_err(|_| STORAGE)?;
        Ok(())
    }

    fn abort(&self, app: &AppHandle, original: &Original) -> Result<()> {
        index(app)?
            .execute("DELETE FROM mobile_versions WHERE job=?", [&self.id])
            .map_err(|_| STORAGE)?;
        let _ = fs::remove_file(self.jpeg(original));
        Ok(())
    }

    fn validate(&self, data: &ImageMetadata, original: &Original) -> Result<()> {
        let snapshot = data
            .snapshots
            .iter()
            .find(|s| s.id == self.snapshot)
            .ok_or("changed")?;
        let link = snapshot.extra.get("immichOutput").ok_or("changed")?;
        if link["jobId"] != self.id
            || link["sourceId"] != original.asset_id
            || link["fingerprint"] != self.fingerprint
            || link["outputKey"] != self.key
            || link["checksum"] != self.checksum
            || ((self.linked || link["assetId"] != Value::Null)
                && link["assetId"].as_str() != self.output.as_deref())
            || linked_settings(data, snapshot, &original.asset_id).is_none()
        {
            return Err("changed");
        }
        Ok(())
    }
}

pub(super) async fn enqueue(
    app: &AppHandle,
    scope: &str,
    original: &Original,
    mut adjustments: Value,
) -> Result<()> {
    active_session(scope)?;
    adjustments.sort_all_objects();
    let path = original.path.to_string_lossy();
    let resources = mobile_resources::fingerprint(&path, &adjustments).map_err(|_| "render")?;
    let settings = ExportSettings::full_resolution();
    let mut visual = adjustments.clone();
    visual_settings(&mut visual);
    let key = sync::fingerprint(&json!([original.asset_id, settings, resources, visual]));
    drop(visual);
    let data = metadata(original)?;
    pending(app, scope, original, &data)?;
    let last = data
        .snapshots
        .iter()
        .rev()
        .filter_map(|s| s.extra.get("immichOutput"))
        .find(|link| link["sourceId"] == original.asset_id);
    if last.is_some_and(|link| link["outputKey"] == key) {
        return Ok(());
    }
    drop(data);
    let rendered = render_mobile(app, path.to_string(), adjustments.clone(), false, false)
        .await
        .map_err(|_| "render")?;
    if mobile_resources::fingerprint(&path, &adjustments).map_err(|_| "render")? != resources {
        return Err("render");
    }
    active_session(scope)?;
    let id = uuid::Uuid::new_v4().to_string();
    let mut job = Job {
        snapshot: format!("s_{id}"),
        id,
        fingerprint: sync::fingerprint(&adjustments),
        key,
        settings,
        checksum: hex::encode(files::sha1_file(&rendered).map_err(|_| STORAGE)?),
        output: None,
        ready: false,
        linked: false,
        members: vec![],
    };
    let jpeg = job.jpeg(original);
    fs::create_dir_all(jpeg.parent().ok_or(STORAGE)?).map_err(|_| STORAGE)?;
    job.store(app, scope, original, false)?;
    if rendered.persist_noclobber(&jpeg).is_err() {
        job.abort(app, original)?;
        return Err(STORAGE);
    }
    let link = json!({
        "jobId":job.id,
        "sourceId":original.asset_id,
        "fingerprint":job.fingerprint,
        "outputKey":job.key,
        "checksum":job.checksum,
    });
    let result = update_sidecar(
        &get_primary_sidecar_path(&original.path),
        &original.path,
        |data| {
            let name = format!(
                "Immich · {}",
                chrono::Utc::now().format("%Y-%m-%d %H:%M:%S UTC")
            );
            let snapshot = push_snapshot(data, name, adjustments);
            snapshot.id.clone_from(&job.snapshot);
            snapshot.extra.insert("immichOutput".into(), link);
        },
    );
    if result.is_err() {
        job.abort(app, original)?;
        return Err(STORAGE);
    }
    job.ready = true;
    job.store(app, scope, original, false)
}

fn confirmed(scope: &str, stacks: Vec<Stack>, output: &str, expected: &[String]) -> Result<Saved> {
    let stack = stacks
        .into_iter()
        .find(|stack| stack.primary_asset_id == output)
        .ok_or("stack")?;
    let online = super::connection(scope)?.ok_or("offline")?;
    let saved = Saved::from_stack(stack, &online).ok_or("stack")?;
    if expected.iter().any(|id| !saved.members.contains(id)) {
        return Err("stack");
    }
    Ok(saved)
}

impl Saved {
    pub(super) fn from_stack(stack: Stack, online: &super::Connection) -> Option<Self> {
        let members = stack.assets.iter().map(|asset| asset.id.clone()).collect();
        let checksums = super::gallery::stack_checksums(&stack);
        let cover = stack.assets.into_iter().find(|asset| {
            asset.id == stack.primary_asset_id && asset.kind == "IMAGE" && !asset.is_trashed
        })?;
        Some(Self {
            job_id: None,
            checksums,
            cover: online.photo(cover),
            members,
        })
    }
}

pub(super) async fn verified_asset(
    client: &ImmichClient,
    output: &str,
    checksum: &str,
    owner: &str,
) -> Result<Asset> {
    if !is_asset_id(output) {
        return Err("invalid");
    }
    let asset = client.asset(output).await.map_err(request_error)?;
    let expected = files::decode_sha1_checksum(checksum).ok_or("invalid")?;
    if asset.id != output
        || asset.owner_id != owner
        || asset.kind != "IMAGE"
        || asset.is_trashed
        || asset
            .checksum
            .as_deref()
            .and_then(files::decode_sha1_checksum)
            != Some(expected)
    {
        return Err("invalid");
    }
    Ok(asset)
}

async fn verify(
    client: &ImmichClient,
    original: &Original,
    output: &str,
    checksum: &str,
    owner: &str,
) -> Result<()> {
    if output == original.asset_id {
        return Err("invalid");
    }
    verified_asset(client, output, checksum, owner)
        .await
        .map(|_| ())
}

async fn publish(app: &AppHandle, scope: &str, original: &Original, mut job: Job) -> Result<Saved> {
    job.ready = true;
    original.reconcile(scope, false).await?;
    let client = active_session(scope)?.ok_or("offline")?;
    let source = client
        .asset(&original.asset_id)
        .await
        .map_err(request_error)?;
    if source.is_trashed
        || source.id != original.asset_id
        || source.owner_id != client.me().await.map_err(request_error)?.id
    {
        return Err("forbidden");
    }
    let jpeg = job.jpeg(original);
    let transfer = UPLOAD.lock().await;
    active_session(scope)?.ok_or("offline")?;
    let output = match job.output.clone() {
        Some(id) => id,
        None => match client
            .check_upload(&job.id, &job.checksum)
            .await
            .map_err(request_error)?
        {
            Some(id) => id,
            None => {
                if !files::matches_checksum(&jpeg, Some(&job.checksum), None).await {
                    return Err(STORAGE);
                }
                active_session(scope)?;
                let modified = chrono::Utc::now().to_rfc3339();
                client
                    .upload(
                        &jpeg,
                        source.file_created_at.as_deref().unwrap_or(&modified),
                        &modified,
                        |_, _| {},
                    )
                    .await
                    .map_err(request_error)?
                    .id
            }
        },
    };
    drop(transfer);
    verify(&client, original, &output, &job.checksum, &source.owner_id).await?;
    active_session(scope)?;
    if job.output.is_none() {
        job.output = Some(output.clone());
        job.store(app, scope, original, false)?;
    }
    let mut stacks = client.stacks().await.map_err(request_error)?;
    let mut primary = None;
    let mut stacked = false;
    let mut members = vec![output.clone(), original.asset_id.clone()];
    for stack in &stacks {
        let contains = |id: &str| stack.assets.iter().any(|a| a.id == id);
        if !contains(&original.asset_id) {
            if contains(&output) {
                return Err("invalid");
            }
            continue;
        }
        primary = Some(stack.primary_asset_id.clone());
        stacked = contains(&output);
        for asset in &stack.assets {
            if !members.contains(&asset.id) {
                members.push(asset.id.clone())
            }
        }
    }
    if job.members.iter().any(|id| !members.contains(id)) {
        return Err("stack");
    }
    let data = metadata(original)?;
    job.validate(&data, original)?;
    let position = data
        .snapshots
        .iter()
        .position(|s| s.id == job.snapshot)
        .ok_or("changed")?;
    let newer = primary.as_deref().is_some_and(|cover| {
        data.snapshots[position + 1..].iter().any(|s| {
            s.extra.get("immichOutput").is_some_and(|link| {
                link["sourceId"] == original.asset_id && link["assetId"] == cover
            })
        })
    });
    if data.snapshots[position].extra["immichOutput"]["assetId"] != output {
        active_session(scope)?;
        let mut linked = false;
        update_sidecar(
            &get_primary_sidecar_path(&original.path),
            &original.path,
            |data| {
                if job.validate(data, original).is_ok()
                    && let Some(s) = data.snapshots.iter_mut().find(|s| s.id == job.snapshot)
                    && let Some(link) = s.extra.get_mut("immichOutput")
                {
                    link["assetId"] = json!(output);
                    linked = true;
                }
            },
        )
        .map_err(|_| STORAGE)?;
        if !linked {
            return Err("changed");
        }
    }
    drop(data);
    original.reconcile(scope, false).await?;
    job.linked = true;
    let cover = if newer {
        let cover = primary.as_deref().ok_or("stack")?;
        let index = members.iter().position(|id| id == cover).ok_or("stack")?;
        members.swap(0, index);
        cover
    } else {
        output.as_str()
    };
    job.members = members;
    job.store(app, scope, original, false)?;
    if !stacked || primary.as_deref() != Some(cover) {
        active_session(scope)?;
        client
            .create_stack(&job.members)
            .await
            .map_err(request_error)?;
        stacks = client.stacks().await.map_err(request_error)?;
    }
    let mut saved = confirmed(scope, stacks, cover, &job.members)?;
    active_session(scope)?;
    original.remember(app, scope, cover)?;
    timeline::remember(app, scope, std::slice::from_ref(&saved.cover), Some(&saved))?;
    job.store(app, scope, original, true)?;
    let _ = fs::remove_file(jpeg);
    saved.job_id = Some(job.id);
    Ok(saved)
}

async fn resume(
    app: &AppHandle,
    scope: &str,
    original: &Original,
    outputs: &mut Vec<Saved>,
) -> Result<()> {
    for job in pending(app, scope, original, &metadata(original)?)? {
        outputs.push(publish(app, scope, original, job).await?);
    }
    Ok(())
}

async fn save_inner(
    app: &AppHandle,
    scope: &str,
    original: &Original,
    adjustments: Value,
) -> Result<Saved> {
    original.check_conflict()?;
    enqueue(app, scope, original, adjustments).await?;
    let mut outputs = vec![];
    resume(app, scope, original, &mut outputs).await?;
    if let Some(saved) = outputs.pop() {
        return Ok(saved);
    }
    original.reconcile(scope, false).await?;
    let data = metadata(original)?;
    let (snapshot, link) = data
        .snapshots
        .iter()
        .rev()
        .filter_map(|s| s.extra.get("immichOutput").map(|l| (s, l)))
        .find(|(_, l)| l["sourceId"] == original.asset_id)
        .ok_or("invalid")?;
    linked_settings(&data, snapshot, &original.asset_id).ok_or("changed")?;
    let output = link["assetId"].as_str().ok_or("changed")?;
    let client = active_session(scope)?.ok_or("offline")?;
    let owner = client.me().await.map_err(request_error)?.id;
    verify(
        &client,
        original,
        output,
        link["checksum"].as_str().ok_or("invalid")?,
        &owner,
    )
    .await?;
    let stacks = client.stacks().await.map_err(request_error)?;
    active_session(scope)?;
    confirmed(
        scope,
        stacks,
        output,
        std::slice::from_ref(&original.asset_id),
    )
}

#[tauri::command]
pub async fn mobile_immich_save(
    app_handle: AppHandle,
    scope: String,
    asset_id: String,
    adjustments: Value,
) -> Result<Value> {
    let original = edits::lookup(&app_handle, &scope, &asset_id)?.ok_or("invalid")?;
    let _guard = original.lock().await;
    match save(&app_handle, &scope, &original, adjustments).await {
        Ok(saved) => serde_json::to_value(saved).map_err(|_| STORAGE),
        Err("queued") => {
            // Use the durable native job identity. The same source can have
            // multiple exports in flight and can be reopened in a new visit.
            let jobs = pending(&app_handle, &scope, &original, &metadata(&original)?)?;
            let job = jobs.last().ok_or("changed")?;
            Ok(json!({"queued":job.id}))
        }
        Err(reason) => Err(reason),
    }
}

pub(super) async fn save(
    app_handle: &AppHandle,
    scope: &str,
    original: &Original,
    adjustments: Value,
) -> Result<Saved> {
    match save_inner(app_handle, scope, original, adjustments).await {
        Err("offline") if queued(app_handle, scope, original)? > 0 => Err("queued"),
        result => result,
    }
}

pub(super) fn sources(app: &AppHandle, scope: &str) -> Result<Vec<(Original, i64)>> {
    let root = edits::root(app, scope)?;
    let db = index(app)?;
    let mut statement = db
        .prepare("SELECT o.asset, o.filename,
            (SELECT COUNT(*) FROM mobile_versions v WHERE v.scope=o.scope AND v.asset=o.asset AND v.done=0)
            FROM originals o WHERE o.scope=? AND o.asset=o.cover")
        .map_err(|_| STORAGE)?;
    statement
        .query_map([scope], |row| {
            let asset_id: String = row.get(0)?;
            let filename: String = row.get(1)?;
            let original = Original {
                path: root.join(&asset_id).join(filename),
                asset_id,
            };
            Ok((original, row.get(2)?))
        })
        .map_err(|_| STORAGE)?
        .collect::<rusqlite::Result<_>>()
        .map_err(|_| STORAGE)
}

pub(super) fn queued(app: &AppHandle, scope: &str, original: &Original) -> Result<i64> {
    index(app)?
        .query_row(
            "SELECT COUNT(*) FROM mobile_versions WHERE scope=? AND asset=? AND done=0",
            params![scope, original.asset_id],
            |row| row.get(0),
        )
        .map_err(|_| STORAGE)
}

#[derive(Default, Serialize)]
pub struct Replay {
    outputs: Vec<Saved>,
    pending: i64,
    error: Option<&'static str>,
}

#[tauri::command]
pub async fn mobile_immich_resume(
    app_handle: AppHandle,
    scope: String,
    publish: bool,
) -> Result<Replay> {
    let online = active_session(&scope)?.is_some() && publish;
    let mut report = Replay::default();
    for (original, count) in sources(&app_handle, &scope)? {
        let _guard = original.lock().await;
        active_session(&scope)?;
        let result = async {
            original.check_conflict()?;
            if !online {
                return Ok(());
            }
            if count > 0 {
                resume(&app_handle, &scope, &original, &mut report.outputs).await?;
            }
            if original.dirty()? {
                original.reconcile(&scope, false).await?;
            }
            Ok(())
        }
        .await;
        if let Err(reason) = result {
            report.error.get_or_insert(reason);
        }
        if !online || result.is_err() {
            report.pending += if online && count > 0 {
                queued(&app_handle, &scope, &original)?
            } else {
                count
            };
            match original.dirty() {
                Ok(true) => report.pending += 1,
                Ok(false) => {}
                Err(reason) => {
                    report.error.get_or_insert(reason);
                }
            }
        }
    }
    active_session(&scope)?;
    Ok(report)
}
