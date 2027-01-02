// The base domains of the full test host's targets (README §14): which environment has its addresses
// under which, what a target forwards for those that run elsewhere, and how a domain changes hands.
import type { Id } from "../src/generated/shapes.js";
import { Refusal, type TenRequestHost } from "../src/fixture-host/index.js";

/** What the host holds of a target that the base domains read and change. */
export interface DomainTarget {
  readonly id: Id;
  baseDomains: string[];
  defaultBaseDomain: string | null;
  readonly drain: unknown;
}

/** A base domain holds at most this many of one target. */
const MOST = 16;

/** A host name at a zone's apex, as far as a name alone says: nothing but the zone. */
const apex = (host: string): boolean => host.split(".").length === 2;

export function fullHostBaseDomains(host: TenRequestHost, targets: ReadonlyMap<Id, DomainTarget>, urlsOf: (environmentId: Id) => readonly string[]) {
  /** The target the DNS records of a base domain lead to: the first that held it, until it is gone. */
  const leading = new Map<string, Id>();
  /** The base domain an environment's default addresses were first given under. */
  const under = new Map<Id, string>();

  const targetOn = (environmentId: Id): Id | undefined => (host.environments.get(environmentId)!.placement as { targetId?: Id }).targetId;

  /** The environment's base domain, its target's default where it has none yet; undefined where neither. */
  const domainOf = (environmentId: Id): string | undefined => {
    const kept = under.get(environmentId);
    if (kept !== undefined && [...targets.values()].some((target) => target.baseDomains.includes(kept))) return kept;
    const given = targets.get(targetOn(environmentId)!)?.defaultBaseDomain;
    if (given) under.set(environmentId, given);
    return given ?? undefined;
  };

  const held = (target: DomainTarget, domains: readonly string[]): void => {
    target.baseDomains = [...domains];
    if (target.defaultBaseDomain === null || !domains.includes(target.defaultBaseDomain)) target.defaultBaseDomain = domains[0] ?? null;
    for (const domain of domains) if (!leading.has(domain)) leading.set(domain, target.id);
  };

  /** The environments of other targets with addresses under a domain, by the target they run on. */
  const running = (domain: string, except: Id): Map<Id, Id[]> => {
    const found = new Map<Id, Id[]>();
    for (const environment of host.environments.values()) {
      const on = targetOn(environment.id);
      if (environment.deletedAt !== null || on === undefined || on === except || urlsOf(environment.id).length === 0 || domainOf(environment.id) !== domain) continue;
      found.set(on, [...(found.get(on) ?? []), environment.id]);
    }
    return found;
  };

  return {
    domainOf,
    held,
    /** What a target answers for environments that run on another: `Forward` by `Forward`, by address. */
    forwards(target: DomainTarget): object[] {
      const found: { address: string; environmentId: Id; record: string }[] = [];
      for (const environment of host.environments.values()) {
        if (environment.deletedAt !== null || targetOn(environment.id) === target.id) continue;
        const domain = domainOf(environment.id);
        if (domain === undefined || leading.get(domain) !== target.id) continue;
        for (const address of urlsOf(environment.id)) {
          const name = address.slice("https://".length);
          // A drained target gives the whole domain up; one still answering the rest gives up this name.
          found.push({ address, environmentId: environment.id, record: target.drain && !apex(name) ? `*.${domain}` : name });
        }
      }
      return found
        .sort((a, b) => a.address.localeCompare(b.address))
        .map(({ address, environmentId, record }) => {
          const { projectId, appId, stageId } = host.environments.get(environmentId)!;
          return { environmentId, project: host.projects.get(projectId), app: host.apps.get(appId), stage: host.stages.get(stageId), address, record, resolvesHere: true, checkedAt: host.at(), error: null };
        });
    },
    /** A drain with nothing of it left: the domains join the destination's, after its own. */
    handOver(from: DomainTarget, to: DomainTarget): void {
      if (from.baseDomains.length === 0) return;
      held(to, [...to.baseDomains, ...from.baseDomains]);
      held(from, []);
    },
    /** Whether a destination could take a drained target's domains beside its own. */
    takes: (from: DomainTarget, to: DomainTarget): boolean => from.baseDomains.length + to.baseDomains.length <= MOST,
    /** Each domain of a target going goes to the one target running apps under it; where several do, nothing is deleted. */
    remove(gone: DomainTarget): void {
      const heirs = gone.baseDomains.map((domain) => {
        const on = running(domain, gone.id);
        if (on.size > 1) {
          throw new Refusal("environment_exists", `Apps on several targets have addresses under ${domain}, a base domain of this target.`, { extensions: { environmentIds: [...on.values()].flat() } });
        }
        return { domain, heir: targets.get([...on.keys()][0]!) };
      });
      for (const { domain, heir } of heirs) {
        leading.delete(domain);
        if (heir) held(heir, [...heir.baseDomains, domain]);
      }
      // The records that led here have nowhere left to lead but to whoever holds the domain.
      for (const [domain, id] of leading) {
        if (id !== gone.id) continue;
        const holder = [...targets.values()].find((target) => target.id !== gone.id && target.baseDomains.includes(domain));
        if (holder) leading.set(domain, holder.id);
        else leading.delete(domain);
      }
    },
  };
}
