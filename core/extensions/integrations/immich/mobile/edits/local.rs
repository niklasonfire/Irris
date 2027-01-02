use super::*;
use crate::platform::documents::Documents;
use std::path::Path;

#[derive(Deserialize)]
pub(super) struct Local {
    path: String,
    project: Option<PathBuf>,
}

pub(super) struct Matched<'a> {
    local: &'a Local,
    pub original: Original,
    digest: [u8; 20],
}

impl Local {
    // Resolve from the account's verified catalog, not a filename or a
    // renderer-supplied checksum. A stack still needs normal source selection.
    pub(super) fn verified(
        &self,
        app: &AppHandle,
        scope: &str,
        id: &str,
    ) -> Result<Option<Matched<'_>>> {
        if !is_asset_id(id) {
            return Err("invalid");
        }
        let db = timeline::index(app)?;
        let user = timeline::catalog_user(scope)?;
        let row: Option<String> = db
            .query_row(
                "SELECT photo FROM catalog_assets WHERE scope=? AND id=? AND owner=?
              AND edited=0 AND state IN ('timeline','archive') AND stack IS NULL",
                params![scope, id, user],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| STORAGE)?;
        let Some(row) = row else { return Ok(None) };
        let photo: Photo = serde_json::from_str(&row).map_err(|_| STORAGE)?;
        let Some(hash) = photo.checksum else {
            return Ok(None);
        };
        let Some(digest) = files::decode_sha1_checksum(&hash) else {
            return Ok(None);
        };
        let session = super::super::session_id(scope)?;
        let evidence = timeline::catalog::matches(
            &db,
            scope,
            &session,
            &user,
            std::slice::from_ref(&hash),
            &[],
        )?;
        let eligible = evidence
            .copies
            .iter()
            .filter(|copy| {
                copy["owned"] == true
                    && copy["edited"] == false
                    && matches!(copy["state"].as_str(), Some("timeline" | "archive"))
            })
            .count();
        let confirmed = evidence
            .preferences
            .get(&hash)
            .map_or(evidence.complete && eligible == 1, |preferred| {
                preferred == id
            });
        if !confirmed {
            return Ok(None);
        }
        let name = &photo.original_file_name;
        if Path::new(name).file_name().and_then(|n| n.to_str()) != Some(name.as_str())
            || !is_supported_image_file(name)
        {
            return Ok(None);
        }
        let original = lookup(app, scope, id)?.unwrap_or(Original {
            path: root(app, scope)?.join(id).join(name),
            asset_id: id.into(),
        });
        Ok((original.asset_id == id).then_some(Matched {
            local: self,
            original,
            digest,
        }))
    }
}

impl Matched<'_> {
    pub(super) async fn cache(&self, app: &AppHandle) -> Result<()> {
        let temp;
        let path = if self.local.path.starts_with("device:") {
            temp = tempfile::tempdir_in(app.path().app_cache_dir().map_err(|_| STORAGE)?)
                .map_err(|_| STORAGE)?;
            app.state::<Documents>()
                .copy_device(&self.local.path, temp.path())
                .await
                .map_err(|_| "permission")?
        } else {
            super::super::library_file(&self.local.path)?
        };
        let original = self.original.clone();
        let digest = self.digest;
        tauri::async_runtime::spawn_blocking(move || {
            import::cache_original(&original, &path, digest)
        })
        .await
        .map_err(|_| STORAGE)?
    }

    // Only a device edit with no independent peer can become the initial
    // project. Keep the document's own sidecar available when signed out.
    pub(super) fn adopt(&self, app: &AppHandle) -> Result<bool> {
        let Some(project) = &self.local.project else {
            return Ok(false);
        };
        let root = app
            .path()
            .app_data_dir()
            .map_err(|_| STORAGE)?
            .join("external-edits");
        let Some(parent) = project.parent() else {
            return Ok(false);
        };
        if !self.local.path.starts_with("device:")
            || parent.parent() != Some(root.as_path())
            || !parent
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
            || !is_supported_image_file(project)
        {
            return Ok(false);
        }
        let Ok(identity) = fs::read_to_string(parent.join(".device-original")) else {
            return Ok(false);
        };
        if identity != format!("{}\n{}", self.local.path, hex::encode(self.digest)) {
            return Ok(false);
        }
        let _sidecar = lock_sidecar(&get_primary_sidecar_path(&self.original.path));
        let local = self.original.local()?;
        let candidate = read_edits(project)?;
        if candidate == json!({}) {
            return Ok(false);
        }
        if local == candidate {
            return Ok(true);
        }
        if local != json!({}) || self.original.base()? != sync::fingerprint(&json!({})) {
            return Ok(false);
        }
        sync::write_sidecar(&self.original.path, &candidate).map_err(|_| STORAGE)?;
        Ok(true)
    }
}
