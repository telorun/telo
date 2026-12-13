//! What the Rust hosts refuse about an Application's boot entries. No Node twin: the Node
//! kernel runs a boot entry's `retry:` and `timeout:` in its step engine, which the Rust kernel
//! does not host yet, so both Rust hosts refuse them at load — `telo check` and the kernel's
//! load read the same refusal — rather than run the entry once, unbounded.

use crate::loaded_types::{LoadedFile, ParseError, ParseErrorOrigin};
use crate::system_kinds::APPLICATION;
use crate::types::kind_of;

/// The boot-entry fields only a step engine honours.
const STEP_ENGINE_FIELDS: [&str; 2] = ["retry", "timeout"];

/// Every `targets[<i>].retry` / `targets[<i>].timeout` an Application document of `file`
/// writes, each a host refusal at the field.
pub fn boot_entry_refusals(file: &LoadedFile) -> Vec<ParseError> {
    let mut refusals = Vec::new();
    for (document_index, manifest) in file.manifests.iter().enumerate() {
        let Some(manifest) = manifest else { continue };
        if kind_of(manifest) != Some(APPLICATION) {
            continue;
        }
        let Some(targets) = manifest.get("targets").and_then(|targets| targets.as_array()) else { continue };
        for (index, target) in targets.iter().enumerate() {
            for field in STEP_ENGINE_FIELDS {
                if target.get(field).is_none() {
                    continue;
                }
                let path = format!("targets[{index}].{field}");
                let range = file.positions.get(document_index).and_then(|p| p.position_index.get(&path)).copied();
                refusals.push(ParseError {
                    document_index,
                    origin: ParseErrorOrigin::HostRefusal(format!(
                        "{path} declares a step's `{field}:`; this kernel does not run the step grammar yet"
                    )),
                    range,
                });
            }
        }
    }
    refusals
}
