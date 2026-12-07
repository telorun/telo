//! The rows of the model. No Node twin.

use crate::record;

record! {
    pub struct TargetRow of "targets" {
        id: String,
        name: String,
        driver: Option<String>,
        settings_json: String,
        settings_generation: i64,
        facts_json: Option<String>,
        grants_json: String,
        update_mode: String,
        status: String,
        checked_at: Option<i64>,
        checks_json: Option<String>,
        test_requested_at: Option<i64>,
        allowed_project_ids_json: Option<String>,
        default_base_domain: Option<String>,
        desired_revision: i64,
        desired_horizon: i64,
        complete_run: Option<String>,
        complete_since: Option<i64>,
        resend_wanted: bool,
        resend_run: Option<String>,
        resend_sequence: Option<i64>,
        local: i64,
        deleted_at: Option<i64>,
        teardown_purge: Option<i64>,
        teardown_answered_at: Option<i64>,
        drain_to_target_id: Option<String>,
        drain_started_at: Option<i64>,
        drain_started_by_json: Option<String>,
        drain_attempt_at: Option<i64>,
        sessions_max: i64,
        version: i64,
        created_at: i64,
        updated_at: i64,
    }
}

record! {
    pub struct ProjectRow of "projects" {
        id: String,
        name: String,
        slug: String,
        default_stage_id: Option<String>,
        had_stage: bool,
        version: i64,
        created_at: i64,
        updated_at: i64,
    }
}

record! {
    pub struct StageRow of "stages" {
        id: String,
        project_id: String,
        name: String,
        slug: String,
        ordinal: i64,
        protected: bool,
        target_id: String,
        version: i64,
        created_at: i64,
        updated_at: i64,
    }
}

record! {
    pub struct AppRow of "apps" {
        id: String,
        project_id: String,
        name: String,
        slug: String,
        /// `workspace` or `oci`.
        source_type: String,
        source_path: Option<String>,
        source_name: Option<String>,
        source_ref: Option<String>,
        deleted_at: Option<i64>,
        restorable_until: Option<i64>,
        version: i64,
        created_at: i64,
        updated_at: i64,
    }
}

record! {
    pub struct EnvironmentRow of "environments" {
        id: String,
        project_id: String,
        app_id: String,
        stage_id: String,
        target_id: String,
        label: String,
        base_domain: Option<String>,
        moved_from_target_id: Option<String>,
        moved_at: Option<i64>,
        data_key_id: String,
        sealed_seed: Vec<u8>,
        replicas: i64,
        cpu_millicores: i64,
        memory_mib: i64,
        start_seconds: i64,
        drain_seconds: i64,
        stop_seconds: i64,
        suspended: bool,
        suspended_reason: Option<String>,
        values_revision: i64,
        deployment_sequence: i64,
        current_deployment_id: Option<String>,
        latest_deployment_id: Option<String>,
        desired_generation: i64,
        address_change_by_json: Option<String>,
        address_error_json: Option<String>,
        health: String,
        health_checked_at: Option<i64>,
        ready_replicas: Option<i64>,
        scale_status: String,
        scale_error_code: Option<String>,
        awaiting_adoption: bool,
        adoption_refusal_json: Option<String>,
        moved_named_target_id: Option<String>,
        generation_floor: Option<i64>,
        deleted_at: Option<i64>,
        deleted_with_app: bool,
        restorable_until: Option<i64>,
        version: i64,
        created_at: i64,
        updated_at: i64,
    }
}

record! {
    pub struct ArchiveRow of "archives" {
        project_id: String,
        digest: String,
        blob_key: String,
        bytes: i64,
        unpacked_bytes: i64,
        entries: i64,
        application_name: String,
        application_version: Option<String>,
        entry: String,
        built_by: String,
        stored_at: i64,
    }
}

record! {
    pub struct SourceArchiveRow of "source_archives" {
        project_id: String,
        digest: String,
        blob_key: String,
        bytes: i64,
        unpacked_bytes: i64,
        entries: i64,
        entry: String,
        stored_at: i64,
    }
}

record! {
    pub struct DeploymentRow of "deployments" {
        id: String,
        environment_id: String,
        project_id: String,
        app_id: String,
        target_id: String,
        sequence: i64,
        trigger_name: String,
        status: String,
        version_json: String,
        archive_digest: Option<String>,
        telo: String,
        kernel: String,
        runtime_json: Option<String>,
        provenance_json: Option<String>,
        origin_json: Option<String>,
        source_deployment_id: Option<String>,
        resolved_at: Option<i64>,
        application_json: Option<String>,
        inputs_json: Option<String>,
        needs_json: Option<String>,
        ports_json: Option<String>,
        platform_json: Option<String>,
        closure_key: Option<String>,
        closure_digest: Option<String>,
        mounts_json: Option<String>,
        addresses_json: Option<String>,
        deployed_json: Option<String>,
        values_revision: i64,
        replicas: i64,
        cpu_millicores: i64,
        memory_mib: i64,
        start_seconds: i64,
        drain_seconds: i64,
        stop_seconds: i64,
        error_json: Option<String>,
        event_sequence: i64,
        fencing_token: i64,
        worker: Option<String>,
        worker_until: Option<i64>,
        status_at: i64,
        adopted: bool,
        version_kept: bool,
        created_by_json: String,
        created_at: i64,
        started_at: Option<i64>,
        finished_at: Option<i64>,
        source_digest: Option<String>,
        runtime_digest: Option<String>,
    }
}

record! {
    pub struct ClosureRow of "closures" {
        closure_key: String,
        digest: String,
        blob_key: String,
        bytes: i64,
        unpacked_bytes: i64,
        files: i64,
        telo: String,
        kernel: String,
        platform_json: String,
        entry: String,
        application_json: String,
        inputs_json: String,
        needs_json: String,
        warnings_json: String,
        stored_at: i64,
    }
}

record! {
    pub struct PreparationRow of "preparations" {
        id: String,
        closure_key: String,
        archive_project_id: Option<String>,
        archive_digest: Option<String>,
        version_json: String,
        runtime_json: String,
        platform_json: String,
        contract: i64,
        entry: String,
        target_id: Option<String>,
        agent_id: Option<String>,
        fencing_token: i64,
        assigned_at: Option<i64>,
        created_at: i64,
    }
}

record! {
    pub struct VolumeRow of "volumes" {
        id: String,
        project_id: String,
        app_id: String,
        environment_id: String,
        target_id: String,
        need: Option<String>,
        access: String,
        size_mib: i64,
        capacity_mib: Option<i64>,
        offering: Option<String>,
        directory: Option<String>,
        state: String,
        generation: i64,
        observed_run: Option<String>,
        observed_sequence: Option<i64>,
        used: bool,
        detached_at: Option<i64>,
        detached_from: Option<String>,
        deletes_at: Option<i64>,
        unheld_at: Option<i64>,
        created_at: i64,
        updated_at: i64,
    }
}

record! {
    pub struct DomainRow of "domains" {
        id: String,
        environment_id: String,
        domain: String,
        challenge_value: String,
        assign_need: Option<String>,
        assign_use: Option<String>,
        verified_at: Option<i64>,
        last_check_at: Option<i64>,
        last_check_code: Option<String>,
        next_check_at: Option<i64>,
        record_missing_since: Option<i64>,
        detached_at: Option<i64>,
        expires_at: Option<i64>,
        apex: Option<i64>,
        created_at: i64,
    }
}

record! {
    pub struct BaseDomainRow of "base_domains" {
        id: String,
        domain: String,
        target_id: Option<String>,
        target_ordinal: i64,
        verified_at: Option<i64>,
        drained_from_target_id: Option<String>,
        created_at: i64,
    }
}
