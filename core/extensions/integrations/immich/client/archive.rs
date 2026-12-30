use super::{Asset, ImmichClient, Method, Value, json};

impl ImmichClient {
    pub async fn trash_enabled(&self) -> Result<bool, String> {
        let features: Value = self
            .json(self.request(Method::GET, "/server/features"), "features")
            .await?;
        if features["trash"] != true {
            return Ok(false);
        }
        let config: Value = self
            .json(self.request(Method::GET, "/server/config"), "server config")
            .await?;
        Ok(config["trashDays"].as_u64().is_some_and(|days| days > 0))
    }

    pub async fn restore_photo(&self, id: &str) -> Result<bool, String> {
        let result: Value = self
            .json(
                self.request(Method::POST, "/trash/restore/assets")
                    .json(&json!({"ids":[id]})),
                "restoring photo",
            )
            .await?;
        Ok(result["count"] == 1)
    }

    pub async fn update_asset(&self, id: &str, body: Value, patch: bool) -> Result<Asset, String> {
        let method = if patch { Method::PATCH } else { Method::PUT };
        self.json(
            self.request(method, &format!("/assets/{id}")).json(&body),
            "updating asset",
        )
        .await
    }
}
