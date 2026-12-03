//! The published telo releases, as their registry lists them. No Node twin.

use std::future::Future;
use std::pin::Pin;

use telorun_http_transport::HttpClient;
use telorun_oci_client::AsyncOciClient;

use crate::model::telo_releases::ReleaseIndex;

const REGISTRY: &str = "ghcr.io";
const REPOSITORY: &str = "telorun/releases/telo";

pub struct RegistryReleases(HttpClient);

impl RegistryReleases {
    pub fn new(http: HttpClient) -> Self {
        Self(http)
    }
}

impl ReleaseIndex for RegistryReleases {
    fn versions(&self) -> Pin<Box<dyn Future<Output = Result<Vec<String>, String>> + Send + '_>> {
        Box::pin(async move {
            let client = AsyncOciClient::new(self.0.clone(), REGISTRY, REPOSITORY);
            client.list_tags().await.map_err(|error| error.to_string())
        })
    }
}
