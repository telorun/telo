/// The blob carrying `telo.yaml` — the only layer located through the OCI
/// manifest. Its bytes are verified against the import pin.
pub const TELO_MANIFEST_LAYER_MEDIA_TYPE: &str = "application/vnd.telo.module.manifest.v1+tar";

/// The pre-layers single-blob artifact: `telo.yaml` and the whole payload in one
/// layer. Still read, because it contains `telo.yaml`.
pub const TELO_LEGACY_LAYER_MEDIA_TYPE: &str = "application/vnd.telo.module.v1+tar";
