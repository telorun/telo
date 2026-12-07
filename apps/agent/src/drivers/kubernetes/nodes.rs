//! What the cluster has to run instances on: the allocatable CPU and memory of the nodes instances may be
//! scheduled on, as `instances.*` selects them. No Node twin.

use serde_json::Value;

use super::api::{ApiError, Cluster, Resource};
use super::settings::Settings;

/// The nodes instances may run on, in all and the largest of them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Nodes {
    pub cpu_millicores: u64,
    pub memory_mib: u64,
    pub largest_cpu_millicores: u64,
    pub largest_memory_mib: u64,
}

/// A quantity of the API, `3500m`, `4`, `16Gi`, `1e3`, in thousandths (`milli`) or in mebibytes.
pub(super) fn quantity(text: &str, milli: bool) -> Option<u64> {
    let split = text.find(|letter: char| letter.is_ascii_alphabetic() && letter != 'e').unwrap_or(text.len());
    let (number, suffix) = text.split_at(split);
    let number: f64 = number.parse().ok()?;
    let factor: f64 = match suffix {
        "" => 1.0,
        "m" => 0.001,
        "k" => 1e3,
        "M" => 1e6,
        "G" => 1e9,
        "T" => 1e12,
        "P" => 1e15,
        "E" => 1e18,
        "Ki" => 1024.0,
        "Mi" => 1024.0 * 1024.0,
        "Gi" => 1024.0 * 1024.0 * 1024.0,
        "Ti" => 1024.0_f64.powi(4),
        "Pi" => 1024.0_f64.powi(5),
        "Ei" => 1024.0_f64.powi(6),
        _ => return None,
    };
    let value = number * factor;
    let scaled = if milli { value * 1000.0 } else { value / (1024.0 * 1024.0) };
    (scaled.is_finite() && scaled >= 0.0).then(|| scaled.floor() as u64)
}

/// What one node gives: its CPU in millicores and its memory in MiB.
fn allocatable(node: &Value) -> Option<(u64, u64)> {
    let allocatable = &node["status"]["allocatable"];
    Some((quantity(allocatable["cpu"].as_str()?, true)?, quantity(allocatable["memory"].as_str()?, false)?))
}

/// The label selector of the nodes instances may run on.
pub fn selector(settings: &Settings) -> String {
    let placement = &settings.instances;
    let mut terms = vec!["kubernetes.io/os=linux".to_owned()];
    if let Some(architecture) = &placement.architecture {
        terms.push(format!("kubernetes.io/arch={architecture}"));
    }
    terms.extend(placement.node_selector.iter().map(|(key, value)| format!("{key}={value}")));
    terms.join(",")
}

pub async fn read(cluster: &Cluster, settings: &Settings) -> Result<Nodes, ApiError> {
    let listed = cluster.list(&Resource::nodes(), None, &selector(settings)).await?;
    let schedulable = listed.items.iter().filter(|node| node["spec"]["unschedulable"] != true);
    Ok(schedulable.filter_map(allocatable).fold(Nodes::default(), |all, (cpu, memory)| Nodes {
        cpu_millicores: all.cpu_millicores.saturating_add(cpu),
        memory_mib: all.memory_mib.saturating_add(memory),
        largest_cpu_millicores: all.largest_cpu_millicores.max(cpu),
        largest_memory_mib: all.largest_memory_mib.max(memory),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quantities_read_as_the_api_writes_them() {
        assert_eq!(quantity("3500m", true), Some(3500));
        assert_eq!(quantity("4", true), Some(4000));
        assert_eq!(quantity("16Gi", false), Some(16 * 1024));
        assert_eq!(quantity("16301604Ki", false), Some(15919));
        assert_eq!(quantity("1e9", false), Some(953));
        assert_eq!(quantity("2G", false), Some(1907));
        assert_eq!(quantity("12q", true), None);
    }
}
