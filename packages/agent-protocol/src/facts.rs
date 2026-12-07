//! What an agent's driver is and what it found. No Node twin.

use std::collections::BTreeMap;

use serde_json::{Map, Value};
use telorun_deploy_protocol::SchemaNode;

use crate::bounds::{
    CAPABILITIES, DETAILS_BYTES, GRANTS, HOSTS, REQUIREMENTS, ROUTING_ADDRESSES, SETTINGS_SCHEMA_BYTES,
    STORAGE_OFFERINGS,
};
use crate::common::{detail, endpoint, host_pattern, sha256, volume_access, EdgeEndpoint, Platform, VolumeAccess};
use crate::desired::Grant;
use crate::edge_intermediate::signing_request;
use crate::public_listener::PublicListener;
use crate::sessions::SessionFacts;
use crate::shape::{
    count, filled_list, json, list, map, nullable, objects, of, optional, text, text_of, word, words, Boolean,
    ShapeError, Text,
};

words! {
    pub enum CapabilityStatus {
        Available = "available",
        Unavailable = "unavailable",
    }

    pub enum StorageGuarantee {
        SingleMachine = "single-machine",
        Replicated = "replicated",
        MultiZone = "multi-zone",
    }

    pub enum StoragePerformance {
        Standard = "standard",
        High = "high",
    }
}

fn driver_name() -> Text {
    text_of("a driver's name", 32, |text| {
        text.starts_with(|letter: char| letter.is_ascii_lowercase())
            && text.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-'))
    })
}

fn capability_name() -> Text {
    text_of("a capability's name", 32, |text| {
        text.starts_with(|letter: char| letter.is_ascii_lowercase())
            && text.bytes().all(|byte| byte.is_ascii_alphanumeric())
    })
}

objects! {
    /// Something a target can do beyond running instances.
    pub struct Capability {
        status: CapabilityStatus = "status", word();
        code: Option<String> = "code", nullable(text(0, 64));
        message: String = "message", detail();
    }

    /// A kind of storage a volume may be made of.
    pub struct StorageOffering {
        id: String = "id", text(1, 64);
        name: String = "name", text(1, 128);
        access: Vec<VolumeAccess> = "access", filled_list(2, volume_access());
        default_for: Vec<VolumeAccess> = "defaultFor", list(2, volume_access());
        expandable: bool = "expandable", Boolean;
        guarantee: StorageGuarantee = "guarantee", word();
        performance: StoragePerformance = "performance", word();
    }

    pub struct DriverFacts {
        name: String = "name", driver_name();
        label: String = "label", text(1, 64);
        /// JSON Schema of the settings it takes; null for none.
        settings_schema: Option<Map<String, Value>> = "settingsSchema", nullable(json(SETTINGS_SCHEMA_BYTES));
        /// What the machine or cluster must be, as sentences.
        requirements: Vec<String> = "requirements", list(REQUIREMENTS, detail());
    }

    /// What the driver runs instances with: an engine, a service manager, a cluster.
    pub struct EngineFacts {
        name: String = "name", text(0, 128);
        version: String = "version", text(0, 128);
        api_version: Option<String> = "apiVersion", nullable(text(0, 64));
    }

    pub struct MachineFacts {
        name: String = "name", text(0, 255);
        system: String = "system", text(0, 255);
        kernel: String = "kernel", text(0, 255);
    }

    /// What there is in all, whatever the machine's own limits are; its memory is what applications may
    /// have of it together.
    pub struct Capacity {
        cpu_millicores: u64 = "cpuMillicores", count();
        memory_mib: u64 = "memoryMiB", count();
        instances: Option<u64> = "instances", nullable(count());
        /// The most one instance may be given.
        instance: InstanceCapacity = "instance", of();
    }

    pub struct InstanceCapacity {
        cpu_millicores: u64 = "cpuMillicores", count();
        memory_mib: u64 = "memoryMiB", count();
    }

    pub struct InstanceLimits {
        #[serde(skip_serializing_if = "Option::is_none")]
        cpu_millicores: Option<u64> = "cpuMillicores", optional(count());
    }

    pub struct PreparationLimits {
        #[serde(skip_serializing_if = "Option::is_none")]
        timeout_seconds: Option<u64> = "timeoutSeconds", optional(count());
        #[serde(skip_serializing_if = "Option::is_none")]
        memory_mib: Option<u64> = "memoryMiB", optional(count());
        #[serde(skip_serializing_if = "Option::is_none")]
        cpu_millicores: Option<u64> = "cpuMillicores", optional(count());
    }

    /// What the machine's own configuration does not let the target's settings exceed, each at the
    /// setting's path; what is absent is not limited.
    pub struct MachineLimits {
        /// Of all applications together.
        #[serde(skip_serializing_if = "Option::is_none")]
        memory_mib: Option<u64> = "memoryMiB", optional(count());
        #[serde(skip_serializing_if = "Option::is_none")]
        instance: Option<InstanceLimits> = "instance", optional(of());
        #[serde(skip_serializing_if = "Option::is_none")]
        preparation: Option<PreparationLimits> = "preparation", optional(of());
        /// The grants that are honoured; all of them where it is absent.
        #[serde(skip_serializing_if = "Option::is_none")]
        grants: Option<Vec<Grant>> = "grants", optional(list(GRANTS, word()));
    }

    pub struct Allocated {
        cpu_millicores: u64 = "cpuMillicores", count();
        memory_mib: u64 = "memoryMiB", count();
        instances: u64 = "instances", count();
    }

    pub struct Disk {
        total_mib: u64 = "totalMiB", count();
        free_mib: u64 = "freeMiB", count();
    }

    pub struct Facts {
        driver: DriverFacts = "driver", of();
        engine: Option<EngineFacts> = "engine", nullable(of());
        machine: MachineFacts = "machine", of();
        /// What instances run on; null until known.
        platform: Option<Platform> = "platform", nullable(of());
        capacity: Capacity = "capacity", of();
        /// What environments are given of it now.
        allocated: Allocated = "allocated", of();
        disk: Option<Disk> = "disk", nullable(of());
        /// What the machine's own configuration limits; null where it limits nothing.
        limits: Option<MachineLimits> = "limits", nullable(of());
        /// Where the target's DNS records point; null behind the operator's own proxy, which is where
        /// they point.
        routing_addresses: Option<Vec<String>> = "routingAddresses", nullable(list(ROUTING_ADDRESSES, text(1, 255)));
        /// The edge this machine runs, where another machine's forwards it requests; null where it runs none.
        edge: Option<EdgeEndpoint> = "edge", nullable(endpoint());
        /// SHA-256 of the machine's own CA certificate (DER), lowercase hex; null without one.
        ca_sha256: Option<String> = "caSha256", nullable(sha256());
        storage_offerings: Vec<StorageOffering> = "storageOfferings", list(STORAGE_OFFERINGS, of());
        capabilities: BTreeMap<String, Capability> = "capabilities", map(CAPABILITIES, capability_name(), of());
        /// Hosts the agent's own configuration has a certificate for, from files or by DNS-01.
        certificate_hosts: Vec<String> = "certificateHosts", list(HOSTS, host_pattern());
        /// Hosts the agent's own configuration forbids.
        refused_hosts: Vec<String> = "refusedHosts", list(HOSTS, host_pattern());
        /// What the driver reports beyond this, shown as it is.
        details: Map<String, Value> = "details", json(DETAILS_BYTES);
        /// Whether the driver keeps each environment and session apart from every other and from the machine;
        /// left out by an agent without the feature `sessions`.
        #[serde(skip_serializing_if = "Option::is_none")]
        isolated: Option<bool> = "isolated", optional(Boolean);
        /// What its `sessions` settings are, as its driver honours them; left out without the feature
        /// `sessions`.
        #[serde(skip_serializing_if = "Option::is_none")]
        sessions: Option<SessionFacts> = "sessions", optional(of());
        /// A certificate signing request (PEM) for the intermediate its edge issues from, of a key that never leaves
        /// the machine; left out where the control plane signs none for it, and by an agent without the feature
        /// `edgeIntermediate`.
        #[serde(skip_serializing_if = "Option::is_none")]
        edge_intermediate_csr: Option<String> = "edgeIntermediateCsr", optional(signing_request());
        /// Where its edge answers the public, which every address of its target is written with; left out by an
        /// agent without the feature `publicListener`, which answers at `https` on 443.
        #[serde(skip_serializing_if = "Option::is_none")]
        public_listener: Option<PublicListener> = "publicListener", optional(of());
    }
}

/// The schema of a driver's settings, which is held to the keywords the deploy protocol's own is
/// written in; `None` for a driver that takes no settings.
pub fn settings_schema(facts: &Facts) -> Result<Option<SchemaNode>, ShapeError> {
    let Some(schema) = &facts.driver.settings_schema else {
        return Ok(None);
    };
    SchemaNode::read(&Value::Object(schema.clone())).map(Some).map_err(|error| {
        let pointer = format!("/facts/driver/settingsSchema{}", error.pointer);
        ShapeError::at("the driver's settings schema", pointer, error.message)
    })
}
