import { createHash } from "node:crypto";

const digestOf = (document) => createHash("sha256").update(document, "utf8").digest("hex");
const titleOf = (text) => ({ text, context: null, lang: "en", computed: false });
const newestFirst = (a, b) => b.version - a.version;

/** A `Dashboards.Store` over a map from each name to its dashboard and versions. */
class KeptStore {
  reads = 0;

  constructor(holds) {
    this.kept = new Map(
      holds.map(({ name, tags = [], document }) => {
        const digest = digestOf(document);
        return [name, { dashboard: { name, version: 1, digest, title: titleOf(name), tags, owner: null }, versions: [{ version: 1, digest, savedAt: 0, actor: null, document }] }];
      }),
    );
  }

  async readDashboard({ name, version }) {
    const kept = this.kept.get(name);
    if (!kept) return { outcome: "absent" };
    const found = kept.versions.find((each) => each.version === (version ?? kept.dashboard.version));
    return { outcome: "found", dashboard: kept.dashboard, version: found ?? null };
  }

  async readDocument({ name, version }) {
    this.reads++;
    const found = this.kept.get(name)?.versions.find((each) => each.version === version);
    return found ? { outcome: "found", document: found.document } : { outcome: "absent" };
  }

  async listDashboards({ after = "", limit }) {
    const names = [...this.kept.keys()].filter((name) => name > after).sort();
    return { dashboards: names.slice(0, limit).map((name) => this.kept.get(name).dashboard), more: names.length > limit };
  }

  async listVersions({ name, before = Infinity, limit }) {
    const versions = (this.kept.get(name)?.versions ?? []).filter(({ version }) => version < before).sort(newestFirst);
    return { versions: versions.slice(0, limit), more: versions.length > limit };
  }

  async saveVersion({ name, expectedVersion, digest, document, title, tags, actor, at }) {
    const kept = this.kept.get(name);
    if (kept?.dashboard.digest === digest) return { outcome: "unchanged", version: kept.dashboard.version };
    const current = kept?.dashboard.version ?? null;
    if (current !== expectedVersion) return { outcome: "conflict", current };
    const version = (current ?? 0) + 1;
    const owner = kept ? kept.dashboard.owner : actor;
    this.kept.set(name, { dashboard: { name, version, digest, title, tags, owner }, versions: [...(kept?.versions ?? []), { version, digest, savedAt: at, actor, document }] });
    return { outcome: "saved", version };
  }

  async removeDashboard({ name, expectedVersion }) {
    const kept = this.kept.get(name);
    if (!kept) return { outcome: "absent" };
    const { version } = kept.dashboard;
    if (version !== expectedVersion) return { outcome: "conflict", current: version };
    this.kept.delete(name);
    return { outcome: "removed", version };
  }
}

export const Store = { create: async ({ holds }) => new KeptStore(holds) };

export const DocumentReads = {
  create: async (resource, ctx) => {
    const store = ctx.resolveRef(resource.store, (value) => typeof value?.reads === "number", () => "'store'", "KeptStore.Store");
    return { invoke: async () => ({ reads: store.reads }) };
  },
};
