/**
 * The single reader of `x-telo-retry-for` — what the retry policy at a kind's
 * field re-attempts, which codes the kind raises into that loop itself, and
 * whether the loop honours the callee's `retryable` marks (`retryable-codes.ts`).
 *
 * A step's own `retry:` sits beside the `invoke:` it re-attempts, so every pass
 * finds both through the step grammar. A kind that drives a handler and retries
 * it on its own — a queue worker re-delivering a message — holds the policy at a
 * field of its own, beside the slot, and raises a code of its own into the loop.
 * The annotation is that relation, as data:
 *
 * ```yaml
 * retry:
 *   $ref: telo://manifest#/$defs/RetryPolicy
 *   x-telo-retry-for:
 *     slot: /invoke
 *     honorsRetryable: true
 *     codes:
 *       ERR_WORKER_TIMEOUT: { description: The attempt overran its timeout. }
 * ```
 *
 * - `slot` — the reference slot whose dispatch is re-attempted. Without it the
 *   policy re-attempts the resource's own call or, on a resource another holds
 *   as a dependency, the calls made through it.
 * - `codes` — beside `slot` alone, in the `throws:` vocabulary's shape, because
 *   the holder is usually a `Telo.Service`, which may declare no `throws:`.
 * - `honorsRetryable` — the promise that the controller runs each attempt under
 *   an attempt record (`openAttempt`) and stops once something may have taken
 *   effect; `{ unless: /<field> }` withdraws it where that field is written.
 *   `telo check` then accepts a retry over a kind that marks its codes.
 *
 * Placement: a named top-level property of the kind's schema holding a retry
 * policy, or, without a `slot`, a bare count of re-attempts. Read only by the
 * analyzer, so there is no runtime twin — the holder's controller runs its own
 * loop.
 *
 * Lenient here, the `ref-slot.ts` precedent: anything unreadable reads as
 * absent, and {@link retryForProblems} is the strict half.
 *
 * Browser-safe: no Node built-ins.
 */
import { appendConcreteKey } from "@telorun/sdk";
import { argumentPlacesAt } from "./call-arguments.js";
import type { ThrowsCodeMeta } from "./resolve-throws-union.js";
import { drivenReads } from "./caught-member.js";
import type { ReadReporter } from "./read-place.js";
import { possibleUses, readRefSlot, transfersControl } from "./ref-slot.js";
import { schemaChildren } from "./value-schema-slot.js";

export const RETRY_FOR_ANNOTATION = "x-telo-retry-for";

/** The fragments a retry field expands from, read off the expansion's stamp. */
const RETRY_POLICY_FRAGMENT = "RetryPolicy";
const RETRY_ATTEMPTS_FRAGMENT = "RetryAttempts";

const KEYS: readonly string[] = ["slot", "codes", "honorsRetryable"];

const CODE_PATTERN = /^[A-Z][A-Z0-9_]*$/;

/** That a loop stops once an attempt may have taken effect. */
export interface HonorsRetryable {
  /** The top-level field whose presence withdraws the promise. */
  readonly unless?: string;
}

/** The annotation, read. */
export interface RetryFor {
  /** The top-level reference slot whose dispatch the policy re-attempts; absent,
   *  the resource's own call or the calls made through it. */
  readonly slot?: string;
  /** Codes the holder raises into the loop itself, beside the slot target's. */
  readonly codes: ReadonlyMap<string, ThrowsCodeMeta>;
  readonly honorsRetryable?: HonorsRetryable;
}

/** An annotation tying its policy to a slot. */
export interface RetryForSlot extends RetryFor {
  readonly slot: string;
}

/** One annotated field of a kind: the policy's field and what it retries. */
export interface RetryForSite<R extends RetryFor = RetryForSlot> {
  readonly field: string;
  readonly retryFor: R;
}

function isObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The single top-level property a pointer names (`/invoke` → `invoke`). */
function topLevelField(pointer: unknown): string | undefined {
  if (typeof pointer !== "string" || !/^\/[^/]+$/.test(pointer)) return undefined;
  return pointer.slice(1).replace(/~1/g, "/").replace(/~0/g, "~");
}

/** The annotation on one schema node, or undefined when it is absent or
 *  unreadable. */
export function readRetryFor(node: Record<string, any> | undefined): RetryFor | undefined {
  const raw = node?.[RETRY_FOR_ANNOTATION];
  if (!isObject(raw) || (raw.slot !== undefined && topLevelField(raw.slot) === undefined)) return undefined;
  const honorsRetryable = raw.honorsRetryable === undefined ? undefined : readHonorsRetryable(raw.honorsRetryable);
  if (raw.honorsRetryable !== undefined && honorsRetryable === undefined) return undefined;
  if (raw.slot === undefined && (honorsRetryable === undefined || raw.codes !== undefined)) return undefined;
  const codes = new Map<string, ThrowsCodeMeta>();
  if (raw.codes !== undefined) {
    if (!isObject(raw.codes)) return undefined;
    for (const [code, meta] of Object.entries(raw.codes)) {
      if (!CODE_PATTERN.test(code) || !isObject(meta)) return undefined;
      codes.set(code, isObject(meta.data) ? { data: meta.data } : {});
    }
  }
  return { ...(raw.slot === undefined ? {} : { slot: raw.slot as string }), codes, ...(honorsRetryable ? { honorsRetryable } : {}) };
}

/** `honorsRetryable` as written, or undefined when it is malformed. */
function readHonorsRetryable(raw: unknown): HonorsRetryable | undefined {
  if (raw === true) return {};
  if (!isObject(raw) || Object.keys(raw).length !== 1) return undefined;
  const unless = topLevelField(raw.unless);
  return unless === undefined ? undefined : { unless };
}

const tiesSlot = (site: RetryForSite<RetryFor>): site is RetryForSite => site.retryFor.slot !== undefined;

/** Every top-level field of a kind's schema whose policy re-attempts a slot's
 *  dispatch. */
export const retryForSites = (schema: unknown): RetryForSite[] => retryForFields(schema).filter(tiesSlot);

/** Every top-level field of a kind's schema carrying the annotation. */
export function retryForFields(schema: unknown): RetryForSite<RetryFor>[] {
  if (!isObject(schema) || !isObject(schema.properties)) return [];
  const out: RetryForSite<RetryFor>[] = [];
  for (const [field, node] of Object.entries(schema.properties)) {
    const retryFor = isObject(node) ? readRetryFor(node) : undefined;
    if (retryFor) out.push({ field, retryFor });
  }
  return out;
}

/** The field of the resource a site's slot names. */
export function retryForTargetField(retryFor: RetryForSlot): string {
  return topLevelField(retryFor.slot)!;
}

/** What `x-telo-retry-for` reads: the throws of what the slot it names
 *  dispatches, as a catch list reads its handler's. */
export const retryForReads: ReadReporter = ({ node, schema }) => {
  const slot = topLevelField(readRetryFor(node)?.slot);
  if (slot === undefined) return [];
  return [
    { kind: "reference", keys: [slot], transitive: true, reads: drivenReads },
    ...argumentPlacesAt(schema, [slot]).map((place) => ({ kind: "value" as const, keys: place })),
  ];
};

export interface RetryForProblem {
  /** Where the annotation is written, from the definition document. */
  readonly path: string;
  readonly message: string;
}

/**
 * Every way a kind's `x-telo-retry-for` annotations are malformed or misplaced —
 * `RETRY_FOR_INVALID` at the annotation. An annotation the reader cannot read is
 * one the throws pass silently skips, which reads as a policy with nothing wrong
 * with it.
 */
export function retryForProblems(definition: {
  metadata?: { name?: unknown };
  schema?: unknown;
}): RetryForProblem[] {
  const schema = definition.schema;
  if (!isObject(schema)) return [];
  const name = String(definition.metadata?.name);
  const problems: RetryForProblem[] = [];
  const properties = isObject(schema.properties) ? schema.properties : {};

  const visit = (node: Record<string, any>, path: string, topLevelField: string | undefined): void => {
    if (node[RETRY_FOR_ANNOTATION] !== undefined) {
      const at = `${path}.${RETRY_FOR_ANNOTATION}`;
      if (topLevelField === undefined) {
        problems.push({
          path: at,
          message:
            `'${name}' declares \`${RETRY_FOR_ANNOTATION}\` at '${at}', where nothing reads it. It ` +
            "belongs on a named top-level property of the kind's schema holding a retry policy.",
        });
      } else {
        problems.push(...annotationProblems(name, node, at, topLevelField, properties));
      }
    }
    for (const child of schemaChildren(node)) {
      const childPath =
        child.at === undefined ? `${path}.${child.keyword}` : `${path}.${child.keyword}.${child.at}`;
      const isTopLevel = node === schema && child.keyword === "properties" && typeof child.at === "string";
      visit(child.schema as Record<string, any>, childPath, isTopLevel ? (child.at as string) : undefined);
    }
  };
  visit(schema, "schema", undefined);
  return problems;
}

function annotationProblems(
  name: string,
  node: Record<string, any>,
  at: string,
  field: string,
  properties: Record<string, any>,
): RetryForProblem[] {
  const problems: RetryForProblem[] = [];
  const problem = (where: string, message: string) =>
    problems.push({ path: where, message: `'${name}' ${message}` });
  const raw = node[RETRY_FOR_ANNOTATION];
  if (!isObject(raw)) {
    problem(at, `\`${RETRY_FOR_ANNOTATION}\` must be an object: { slot?: /<field>, codes?: { <CODE>: { description, data? } }, honorsRetryable?: true | { unless: /<field> } }.`);
    return problems;
  }
  for (const key of Object.keys(raw)) {
    if (!KEYS.includes(key)) {
      problem(appendConcreteKey(at, key), `\`${RETRY_FOR_ANNOTATION}\` has no key '${key}' — only 'slot', 'codes' and 'honorsRetryable'.`);
    }
  }
  const tied = raw.slot !== undefined;
  if (node["x-telo-fragment"] !== RETRY_POLICY_FRAGMENT && (tied || node["x-telo-fragment"] !== RETRY_ATTEMPTS_FRAGMENT)) {
    problem(
      at,
      `annotates '${field}', which does not hold a retry policy. Write the field as ` +
        "`$ref: telo://manifest#/$defs/RetryPolicy` beside the annotation.",
    );
  }
  if (raw.honorsRetryable !== undefined) {
    const honors = readHonorsRetryable(raw.honorsRetryable);
    if (!honors) {
      problem(`${at}.honorsRetryable`, "writes 'honorsRetryable' as neither `true` nor { unless: /<field> }, naming one top-level field of the kind.");
    } else if (honors.unless !== undefined && !(honors.unless in properties)) {
      problem(`${at}.honorsRetryable.unless`, `names '${raw.honorsRetryable.unless}', which is no field the kind's 'schema:' declares.`);
    }
  }
  if (!tied) {
    if (raw.honorsRetryable === undefined) {
      problem(at, `says nothing at '${field}': write the 'slot' the policy re-attempts, 'honorsRetryable', or both.`);
    }
    if (raw.codes !== undefined) {
      problem(`${at}.codes`, "lists 'codes' with no 'slot': a kind retrying its own call declares its codes in `throws:`.");
    }
    return problems;
  }
  const target = topLevelField(raw.slot);
  if (target === undefined) {
    problem(
      `${at}.slot`,
      "names its slot with 'slot', a JSON Pointer to one top-level field of the kind (/invoke).",
    );
  } else {
    const slot = isObject(properties[target]) ? readRefSlot(properties[target]) : undefined;
    if (!slot) {
      problem(
        `${at}.slot`,
        `names '${raw.slot}' as the slot '${field}' retries, but the kind declares no reference slot there.`,
      );
    } else if (!possibleUses(slot).some(transfersControl) && possibleUses(slot).length > 0) {
      problem(
        `${at}.slot`,
        `names '${raw.slot}' as the slot '${field}' retries, but that slot transfers no control — ` +
          "a held dependency is never dispatched, so nothing there is re-attempted.",
      );
    }
  }
  if (raw.codes !== undefined) {
    if (!isObject(raw.codes)) {
      problem(`${at}.codes`, "lists its own codes as a map: { <CODE>: { description, data? } }.");
    } else {
      for (const [code, meta] of Object.entries(raw.codes)) {
        const where = `${at}.codes.${code}`;
        if (!CODE_PATTERN.test(code)) {
          problem(where, `names code '${code}', which is not an upper-case code (ERR_QUEUE_TIMEOUT).`);
        }
        if (!isObject(meta) || typeof meta.description !== "string") {
          problem(where, `describes code '${code}' with no 'description' — say when the kind raises it.`);
          continue;
        }
        for (const key of Object.keys(meta)) {
          if (key !== "description" && key !== "data") {
            problem(appendConcreteKey(where, key), `describes code '${code}' with '${key}' — only 'description' and 'data'.`);
          }
        }
        if (meta.data !== undefined && !isObject(meta.data)) {
          problem(`${where}.data`, `types code '${code}''s data with something that is not a JSON Schema object.`);
        }
      }
    }
  }
  return problems;
}
