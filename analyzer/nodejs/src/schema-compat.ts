import { parseConcretePath } from "@telorun/sdk";
import { resolveSchemaReference } from "./schema-reference.js";
import { isRefSentinel } from "@telorun/templating";
import { WELL_KNOWN_TYPE_NAMES, type CelType, type PrimitiveName } from "@telorun/cel";
import {
  celBaseOfValueType,
  celTypeOfValueType,
  decodePlainInteger,
  hostAnchorOf,
  isCelRecord,
  plainEncodingOf,
  readValueTypeSlot,
  VALUE_TYPE_BINDINGS,
  valueBrandBases,
  valueTypeOf,
  valueTypePlaceholder,
} from "@telorun/sdk";
import { carrying, lacking, refusedByUnion, type Witness } from "./admitted-witness.js";
import { canonicalJson } from "./canonical-json.js";
import { inheritSchemaPlace } from "./schema-provenance.js";
import { composeStoodIn, memberForbidden, memberSlotSchema, memberSlotSchemas, membersSlotOf } from "./members-value-slot.js";
import { liftFragmentDefs } from "./manifest-schemas.js";
import { deepEquals } from "./migrations/match.js";
import { readStandIn, type StandIns } from "./stand-in-findings.js";
import { teloFormatOf } from "./telo-format.js";
import { tokenSetRefusal } from "./token-set.js";
import { assertValidationAllowed } from "./reader-extent.js";

export interface CompatibilityResult {
  compatible: boolean;
  issues: string[];
  /** Each issue with where it lies, in `issues` order. */
  conflicts: CompatibilityConflict[];
}

export interface CompatibilityConflict {
  message: string;
  /** True when the conflict sits beneath a type argument of a value type both
   *  sides name; a union's takes the union's own position. */
  beneathTypeArgument: boolean;
  /** The admitted values it refuses, where every one has to be taken
   *  (`everySourceValue`). */
  refuses?: Witness;
}

/** How an issue names the two sides — the value produced, and the slot it must
 *  fill — so a caller reports a mismatch in its own reader's terms. */
export interface CompatibilityRoles {
  source: string;
  target: string;
}

const DEFAULT_ROLES: CompatibilityRoles = { source: "source", target: "target" };

export interface CompatibilityOptions {
  /** The target is the schema a value is validated against with its defaults
   *  filled first (a resource's fields, a call's arguments), so a required
   *  member whose own schema declares a `default` is never missing. Off for a
   *  contract no validator fills, such as an ancestor's `outputType`. */
  targetFillsDefaults?: boolean;
  /** The target is the schema the value is validated against as a whole (a
   *  contract), so a member the source always carries is refused where a closed
   *  object does not name it, and where the target types it otherwise though it
   *  requires none. Off where a value is read through the target, whose reader
   *  ignores a member it does not name. */
  targetRefusesUndeclared?: boolean;
  /** The source is the contract a value is held to before it reaches the target
   *  unchanged, and every value it admits has to be taken: a member it names may
   *  be present though it requires none, and one it leaves optional with no
   *  `default` may be absent. A union target refuses where one admitted value is
   *  refused by every alternative. Off where the source is one value's own shape. */
  everySourceValue?: boolean;
}

/** The alternatives a union node declares, or undefined when it is not one.
 *  `anyOf` and `oneOf` are one question here — which branches could accept this
 *  value — and their difference (exactly-one vs at-least-one) is a validation
 *  rule, not a compatibility one. */
export function unionBranches(schema: Record<string, any>): Record<string, any>[] | undefined {
  const branches = schema.anyOf ?? schema.oneOf;
  if (!Array.isArray(branches) || branches.length === 0) return undefined;
  return branches.filter((b) => b && typeof b === "object") as Record<string, any>[];
}

/**
 * Conservative structural JSON Schema compatibility check — is a value shaped
 * like `source` acceptable where `target` is declared?
 *
 * COVARIANT, because the values this compares are consumed by reading: a
 * narrower element satisfies a slot declaring a wider one. Only DEFINITE
 * mismatches are flagged — a missing required field, a primitive type conflict,
 * a disagreeing type argument. Anything ambiguous (`anyOf` / `oneOf` / `allOf`,
 * an absent `type`, an undeclared argument) is treated as compatible, so an
 * unmigrated producer and consumer keep checking exactly as they did.
 *
 * The traversal is written here rather than reused: the function this replaced
 * compared only `type` for the names in `target.required` and descended only
 * into objects, so a stream of arrays of strings and a stream of arrays of
 * integers both read as `array` and passed — leaving argument checking inert on
 * exactly the nested shapes it exists for. What survives from it is its posture.
 *
 * `resolveRef` sees through a named shape. Declaring a shape once and
 * referencing it is the sanctioned way to reuse one, so without it two such
 * arguments present as opaque nodes carrying no information — the same reason
 * {@link withLiveValuesSkipped} takes one.
 */
export function checkSchemaCompatibility(
  source: Record<string, any>,
  target: Record<string, any>,
  resolveRef?: (ref: string) => Record<string, any> | undefined,
  roles: CompatibilityRoles = DEFAULT_ROLES,
  options: CompatibilityOptions = {},
): CompatibilityResult {
  // Content-answering: every reference is read through, so nothing is deferred
  // and the judgement is its conflicts alone.
  const { conflicts } = judgeSchemaCompatibility(contentSide(source), contentSide(target), contentLookup(resolveRef), roles, options);
  return {
    compatible: conflicts.length === 0,
    issues: conflicts.map((conflict) => conflict.message),
    conflicts: [...conflicts],
  };
}

/** Where a side of a comparison is: the node, the document its own `#/…`
 *  references resolve against, and the node's JSON Pointer there. */
export interface CompatSide {
  readonly node: Record<string, any>;
  readonly root: Record<string, any>;
  /** `#`, or `#/…`. */
  readonly at: string;
  /** Names the document, for a message saying where a side is. */
  readonly doc: CompatDocument;
}

export interface CompatDocument {
  readonly label: string;
}

const NO_DOCUMENT: CompatDocument = { label: "" };

const contentSide = (node: Record<string, any>): CompatSide => ({ node, root: node, at: "#", doc: NO_DOCUMENT });

/** What the comparison reads of the references it meets. */
export interface CompatLookup {
  /** The named shape a reference node names, where the comparison defers the
   *  pair rather than reading it; undefined to read on. */
  defers?(node: Record<string, any>): { readonly target: string; readonly pointer: string } | undefined;
  /** The side a reference node names, read in place; the side itself when it
   *  names nothing the lookup answers. */
  follow(side: CompatSide, other: CompatSide): CompatSide;
  /** A union every alternative of which fails on its own content, some
   *  through a deferred pair, is kept as a union term rather than a conflict:
   *  its reasons read the pairs, as a judgement reading through them words it. */
  readonly deferFailedUnions?: boolean;
  /** What makes two reference pairs met on one descent the same question. */
  guardKey(source: CompatSide, target: CompatSide): string;
}

/** The lookup reading every reference through `resolveRef`, one hop. */
export function contentLookup(resolveRef: RefResolver): CompatLookup {
  return {
    follow: (side) => {
      if (!resolveRef || typeof side.node.$ref !== "string") return side;
      const resolved = resolveRef(side.node.$ref);
      return resolved ? { ...side, node: resolved } : side;
    },
    guardKey: (source, target) => `${source.node.$ref}|${target.node.$ref}`,
  };
}

/** One side of a deferred pair: a reference to a named shape, or a node of
 *  the document the judgement reads. */
export type PairSide =
  | { readonly named: false; readonly side: CompatSide }
  | {
      readonly named: true;
      /** The reference node as the comparison met it. */
      readonly holder: CompatSide;
      readonly target: string;
      readonly pointer: string;
    };

/** A comparison the judgement depends on and does not read: one of its sides
 *  is a named shape. */
export interface DeferredPair {
  readonly source: PairSide;
  readonly target: PairSide;
  /** Where in the comparison it is met. */
  readonly path: string;
  /** Where among its scope's conflicts it is met. */
  readonly order: CompatOrder;
  readonly beneathTypeArgument: boolean;
  readonly fillsDefaults: boolean;
  /** The unions it is compared as an alternative of, outermost first. */
  readonly under: readonly UnionTerm[];
}

/** A union whose verdict depends on deferred pairs: it fails where every
 *  alternative does. */
export interface UnionTerm {
  readonly path: string;
  /** Names the source's union among those met at its path. */
  readonly source: string;
  readonly beneathTypeArgument: boolean;
  /** Where among its scope's conflicts it is met. */
  readonly order: CompatOrder;
  /** Each alternative in written order: failing on its own, or depending on
   *  deferred pairs and nested unions, all of which it needs. */
  readonly alternatives: UnionAlternative[];
}

/** Where a deferred pair or a union is met among the conflicts of its scope:
 *  after `conflicts` of them, and after every pair or union of a lower `seq`. */
export interface CompatOrder {
  readonly conflicts: number;
  readonly seq: number;
}

let nextSeq = 0;
const orderIn = (scope: { readonly conflicts: readonly unknown[] }): CompatOrder => ({ conflicts: scope.conflicts.length, seq: nextSeq++ });

/** What an alternative's own comparison found: its conflicts, and the pairs
 *  and unions it holds beside them. */
export interface AlternativeProbe {
  readonly conflicts: readonly CompatibilityConflict[];
  readonly pairs: readonly DeferredPair[];
  readonly unions: readonly UnionTerm[];
}

export type UnionAlternative =
  | { readonly fails: true; readonly source: number; readonly reasons: readonly string[]; readonly probe: AlternativeProbe }
  | { readonly fails: false; readonly source: number; readonly pairs: readonly DeferredPair[]; readonly unions: readonly UnionTerm[] };

/**
 * A comparison judged as far as its own content goes: the conflicts it finds
 * on its own, and what else it holds only where — every deferred pair outside
 * a union compatible (`pairs`), every union keeping an alternative (`unions`).
 * `deferred` is every deferred pair it depends on, wherever.
 */
export interface CompatJudgement {
  readonly conflicts: readonly CompatibilityConflict[];
  readonly pairs: readonly DeferredPair[];
  readonly unions: readonly UnionTerm[];
  readonly deferred: readonly DeferredPair[];
}

interface JudgeScope {
  readonly conflicts: CompatibilityConflict[];
  readonly pairs: DeferredPair[];
  readonly unions: UnionTerm[];
  readonly deferred: DeferredPair[];
  readonly under: readonly UnionTerm[];
  readonly refusesUndeclared: boolean;
  readonly everySourceValue: boolean;
}

/** The comparison of {@link checkSchemaCompatibility}, read through `lookup`. */
export function judgeSchemaCompatibility(
  source: CompatSide,
  target: CompatSide,
  lookup: CompatLookup,
  roles: CompatibilityRoles = DEFAULT_ROLES,
  options: CompatibilityOptions & {
    /** The pair sits beneath a type argument of a value type both sides name. */
    readonly beneathTypeArgument?: boolean;
    /** Where in an enclosing comparison the pair is met: what its messages name. */
    readonly path?: string;
  } = {},
): CompatJudgement {
  assertValidationAllowed("a schema compatibility judged");
  const scope: JudgeScope = {
    conflicts: [],
    pairs: [],
    unions: [],
    deferred: [],
    under: [],
    refusesUndeclared: options.targetRefusesUndeclared === true,
    everySourceValue: options.everySourceValue === true,
  };
  compare(source, target, options.path ?? "", scope, lookup, new Set(), undefined, roles, options.beneathTypeArgument === true, options.targetFillsDefaults === true);
  return scope;
}

/** The pairs of nodes whose comparisons are under way, innermost first. */
interface OpenPairs {
  readonly source: object;
  readonly target: object;
  readonly above: OpenPairs | undefined;
}

const isOpenPair = (source: object, target: object, open: OpenPairs | undefined): boolean => {
  for (let at = open; at; at = at.above) if (at.source === source && at.target === target) return true;
  return false;
};

type RefResolver = ((ref: string) => Record<string, any> | undefined) | undefined;

/** JSON types compare by containment: every `integer` is a `number`, so one
 *  satisfies a slot declaring the other, and not the reverse. */
function jsonTypeSatisfies(source: string, target: string): boolean {
  return source === target || (source === "integer" && target === "number");
}

/** A JSON Pointer segment, escaped. */
const segment = (key: string | number): string => String(key).replace(/~/g, "~0").replace(/\//g, "~1");

const beneath = (side: CompatSide, node: Record<string, any>, ...keys: (string | number)[]): CompatSide => ({
  node,
  root: side.root,
  at: `${side.at}/${keys.map(segment).join("/")}`,
  doc: side.doc,
});

/** Keywords that annotate a node and constrain no value. */
const ANNOTATION_KEYWORDS = new Set(["title", "description", "$comment", "examples", "deprecated", "readOnly", "writeOnly"]);

/** A node constraining nothing but its `type`, beside an `allOf` of one inline
 *  part, read as that part: the two are the same conjunction, which the judge
 *  otherwise leaves unjudged. A part that is a reference, a type the part
 *  contradicts, or any other keyword beside keeps the node as it is. */
function soleConjunct(side: CompatSide): CompatSide {
  const { allOf, type, ...rest } = side.node;
  if (!Array.isArray(allOf) || allOf.length !== 1) return side;
  const part = allOf[0];
  if (!part || typeof part !== "object" || typeof part.$ref === "string") return side;
  if (Object.keys(rest).some((key) => !ANNOTATION_KEYWORDS.has(key))) return side;
  if (type !== undefined && part.type !== undefined && JSON.stringify(type) !== JSON.stringify(part.type)) return side;
  return beneath(side, type === undefined || part.type !== undefined ? part : { type, ...part }, "allOf", 0);
}

/** A union node's alternatives as sides, each at its written index: a value of
 *  one is the union's shared base AND the branch, so a branch is read with the
 *  base's own keys beneath its own (`type: object` beside `anyOf`). */
function branchSides(side: CompatSide): CompatSide[] | undefined {
  if (!unionBranches(side.node)) return undefined;
  const key = side.node.anyOf != null ? "anyOf" : "oneOf";
  const out: CompatSide[] = [];
  (side.node[key] as unknown[]).forEach((branch, index) => {
    if (branch && typeof branch === "object") {
      out.push(beneath(side, branchOverBase(side.node, key, branch as Record<string, any>), key, index));
    }
  });
  return out;
}

/** `branch` over the shared base of the union `node` holds it under `key` —
 *  the base's `properties` beneath the branch's, `required` joined — or
 *  `branch` itself where the base declares no `type` or `properties`, and for
 *  a reference, which is read as the shape it names. */
function branchOverBase(node: Record<string, any>, key: string, branch: Record<string, any>): Record<string, any> {
  if ((node.type === undefined && node.properties === undefined) || typeof branch.$ref === "string") return branch;
  const { [key]: _union, ...base } = node;
  const required = [...(Array.isArray(base.required) ? base.required : []), ...(Array.isArray(branch.required) ? branch.required : [])];
  return {
    ...base,
    ...branch,
    ...(base.properties !== undefined || branch.properties !== undefined
      ? { properties: { ...(base.properties ?? {}), ...(branch.properties ?? {}) } }
      : {}),
    ...(required.length > 0 ? { required: [...new Set(required)] } : {}),
  };
}

function compare(
  rawSource: CompatSide,
  rawTarget: CompatSide,
  path: string,
  scope: JudgeScope,
  lookup: CompatLookup,
  seen: Set<string>,
  above: OpenPairs | undefined,
  roles: CompatibilityRoles,
  beneathTypeArgument: boolean,
  fillsDefaults: boolean,
): void {
  // What a type argument holds is no member of the value: only what holds the
  // type is.
  const place = beneathTypeArgument ? path.slice(0, path.indexOf("<")) : path;
  const issues = {
    push: (message: string, refuses: Witness = carrying(place)) =>
      scope.conflicts.push({ message, beneathTypeArgument, ...(scope.everySourceValue ? { refuses } : {}) }),
  };
  const member = (field: string, held: (path: string) => Witness): Witness => (beneathTypeArgument ? carrying(place) : held(`${path}/${field}`));
  if (!rawSource.node || !rawTarget.node || typeof rawSource.node !== "object" || typeof rawTarget.node !== "object") {
    return;
  }
  // A named shape on either side is a pair of its own, judged where its classes
  // are known: this comparison depends on it and never reads into it.
  if (deferred(rawSource, rawTarget, path, scope, lookup, beneathTypeArgument, fillsDefaults)) return;
  // A recursive shape reached through the same pair of references twice is the
  // same question again; answering it once terminates and loses nothing.
  //
  // The key is the REFERENCE PAIR and deliberately not the path. A path grows on
  // every descent, so a key containing it is new every time and the guard never
  // fires — which is a stack overflow on the first self-referential shape, taking
  // every other diagnostic in the file with it. It also has to be this way to be
  // correct rather than merely terminating: comparing two schemas gives the same
  // answer wherever they are reached from, so the second visit has nothing to add.
  if (typeof rawSource.node.$ref === "string" && typeof rawTarget.node.$ref === "string") {
    const key = lookup.guardKey(rawSource, rawTarget);
    if (seen.has(key)) return;
    seen.add(key);
  }
  const followedSource = lookup.follow(rawSource, rawTarget);
  const followedTarget = lookup.follow(rawTarget, rawSource);
  // A pair met again beneath itself, which only one side need reach through a
  // reference (a union whose branch is the union), is that question still open.
  if (isOpenPair(followedSource.node, followedTarget.node, above)) return;
  const open: OpenPairs = { source: followedSource.node, target: followedTarget.node, above };
  const sourceSide = soleConjunct(followedSource);
  const targetSide = soleConjunct(followedTarget);
  if (deferred(sourceSide, targetSide, path, scope, lookup, beneathTypeArgument, fillsDefaults)) return;
  const source = sourceSide.node;
  const target = targetSide.node;

  // A union is ALTERNATIVES, so it is compared by distributing over branches on
  // both sides: a definite conflict is one where no source-branch/target-branch
  // pair agrees. Returning silently the moment either side was a union — which
  // is what this did — switched the whole comparison off for any slot that
  // accepts more than one shape, and those are exactly the slots where a value
  // type carries the only information distinguishing the branches.
  //
  // `allOf` is a conjunction rather than a choice, so it keeps the old posture:
  // it says too little to judge and stays compatible.
  if (source.allOf || target.allOf) return;
  const sourceBranches = branchSides(sourceSide);
  const targetBranches = branchSides(targetSide);
  if (sourceBranches || targetBranches) {
    const lefts = sourceBranches ?? [sourceSide];
    const rights = targetBranches ?? [targetSide];
    const union: UnionTerm = { path: path || "/", source: sourceSide.at, beneathTypeArgument, order: orderIn(scope), alternatives: [] };
    const kept: DeferredPair[] = [];
    for (const [index, left] of lefts.entries()) {
      for (const right of rights) {
        const probe: JudgeScope = {
          conflicts: [],
          pairs: [],
          unions: [],
          deferred: [],
          under: [...scope.under, union],
          refusesUndeclared: scope.refusesUndeclared,
          everySourceValue: scope.everySourceValue,
        };
        // A fresh `seen` per probe: a pair rejected on one branch must not mark
        // a reference pair visited for the next, which would silently pass it.
        compare(left, right, path, probe, lookup, new Set(seen), open, roles, beneathTypeArgument, fillsDefaults);
        if (probe.conflicts.length > 0) {
          // An alternative failing on its own depends on nothing.
          const own = probe.conflicts.map((conflict) => conflict.message);
          union.alternatives.push({ fails: true, source: index, reasons: own, probe });
          continue;
        }
        if (probe.pairs.length === 0 && probe.unions.length === 0) return;
        union.alternatives.push({ fails: false, source: index, pairs: probe.pairs, unions: probe.unions });
        kept.push(...probe.deferred);
      }
    }
    const deferredWithin = (alternative: UnionAlternative) => alternative.fails && (alternative.probe.pairs.length > 0 || alternative.probe.unions.length > 0);
    if (union.alternatives.every((alternative) => alternative.fails) && !(lookup.deferFailedUnions && union.alternatives.some(deferredWithin))) {
      const conflict = unionConflict(union, union.alternatives.map((alternative) => (alternative.fails ? alternative.probe.conflicts : [])));
      if (conflict) scope.conflicts.push(conflict);
      return;
    }
    scope.unions.push(union);
    scope.deferred.push(...kept);
    return;
  }

  // Value types first: an `instance` representation has no JSON `type` to
  // compare, so its identity IS the comparison — and its arguments are where the
  // real information lives.
  const sourceType = readValueTypeSlot(source);
  const targetType = readValueTypeSlot(target);
  if (sourceType && targetType) {
    if (sourceType.name !== targetType.name) {
      issues.push(
        `${path || "/"}: value type mismatch — ${roles.source} is '${sourceType.name}', ${roles.target} expects '${targetType.name}'`,
      );
      return;
    }
    for (const [argument, targetArg] of Object.entries(targetType.args)) {
      const sourceArg = sourceType.args[argument];
      // An omitted argument is *any*, in BOTH directions. That is what keeps a
      // bare `Telo.Stream` flowing into a typed slot and vice versa, so nothing
      // that does not declare its element is forced to.
      if (sourceArg === undefined) continue;
      // A bound constrains the value, as JSON Schema's `minimum` does a number's, and
      // is judged on the value; two types differing in their bounds may still share it.
      if (targetType.entry?.parameters.some((p) => p.bound && p.name === argument)) continue;
      // A directory's required entries are a floor a path is judged by where it is
      // read: a source requiring other entries says nothing about these.
      if (targetType.entry?.parameters.some((p) => p.hostContains && p.name === argument)) continue;
      const tokenParameter = targetType.entry?.parameters.find((p) => p.token && p.name === argument);
      if (tokenParameter?.token) {
        const refusal = tokenSetRefusal({ name: argument, token: tokenParameter.token }, sourceArg, targetArg, roles);
        if (refusal) scope.conflicts.push({ message: `${path}<${argument}>: ${refusal}`, beneathTypeArgument: true });
        continue;
      }
      // A host-entry or media-type argument is a token, compared by equality.
      if (targetType.entry?.parameters.some((p) => (p.hostEntry || p.hostMediaType) && p.name === argument)) {
        if (sourceArg !== targetArg) {
          scope.conflicts.push({
            message:
              `${path}<${argument}>: ${roles.source} names a ${JSON.stringify(sourceArg)}, ` +
              `${roles.target} expects a ${JSON.stringify(targetArg)}`,
            beneathTypeArgument: true,
          });
        }
        continue;
      }
      compare(
        beneath(sourceSide, sourceArg as Record<string, any>, X_TELO_TYPE_KEY, argument),
        beneath(targetSide, targetArg as Record<string, any>, X_TELO_TYPE_KEY, argument),
        `${path}<${argument}>`,
        scope,
        lookup,
        seen,
        open,
        roles,
        true,
        fillsDefaults,
      );
    }
    return;
  }

  // One side declares a value type and the other does not. A `json`
  // representation refines a base type, so it stands as that base on the side
  // declaring it — a `Telo.TcpPort` into a plain `integer` or `number` slot is
  // gradual typing working. An `instance` is not JSON at all, so ANY declared
  // JSON type on the other side is a definite conflict; a side declaring no type
  // at all is still saying nothing and stays compatible.
  if (Boolean(sourceType) !== Boolean(targetType)) {
    const declared = (sourceType ?? targetType)!;
    const other = sourceType ? target : source;
    // A target admitting text is satisfied by a source declaring a string: it is read
    // through the target's encoding where it arrives, and refused there if it does not.
    if (targetType?.entry?.acceptsText !== undefined && writtenJsonTypes(source).includes("string")) return;
    // A `fromHost` type is made only by anchoring, so its base does not satisfy
    // it: a target declaring one is refused by any source that says what it is.
    if (
      targetType?.entry?.fromHost !== undefined &&
      (source.type !== undefined || source.const !== undefined || source.enum !== undefined)
    ) {
      issues.push(
        `${path || "/"}: value type mismatch — ${roles.target} expects '${targetType.name}', ${roles.source} is a plain value`,
      );
      return;
    }
    const otherTypes = writtenJsonTypes(other);
    if (declared.entry && otherTypes.length > 0) {
      const base = celBaseOfValueType(declared.entry);
      const asJson = base === undefined ? undefined : declared.entry.base;
      const fits =
        asJson !== undefined &&
        otherTypes.some((type) => (sourceType ? jsonTypeSatisfies(asJson, type) : jsonTypeSatisfies(type, asJson)));
      if (!fits) {
        issues.push(
          `${path || "/"}: value type mismatch — ${
            sourceType ? `${roles.source} is` : `${roles.target} expects`
          } '${declared.name}', ${sourceType ? `${roles.target} expects` : `${roles.source} is`} '${otherTypes.join(" | ")}'`,
        );
        return;
      }
    }
  }

  // Only flag definite type clashes: no type one side may hold is one the other
  // takes. An absent `type` is read off the node's `const` / `enum` values.
  const sourceTypes = declaredJsonTypes(source, false);
  const targetTypes = declaredJsonTypes(target, true);
  if (
    sourceTypes.length > 0 &&
    targetTypes.length > 0 &&
    !sourceTypes.some((from) => targetTypes.some((to) => jsonTypeSatisfies(from, to)))
  ) {
    issues.push(
      `${path || "/"}: type mismatch — ${roles.source} is '${sourceTypes.join(" | ")}', ${roles.target} expects '${targetTypes.join(" | ")}'`,
    );
    return;
  }

  // A finite set of values the source holds, against the target's: when the
  // target allows none of them the conflict is definite.
  const sourceValues = allowedValues(source);
  const targetValues = allowedValues(target);
  if (
    sourceValues &&
    targetValues &&
    !sourceValues.some((value) => targetValues.some((allowed) => sameJson(value, allowed)))
  ) {
    issues.push(
      `${path || "/"}: ${roles.source} is ${sourceValues.map((v) => JSON.stringify(v)).join(" | ")}, ` +
        `which ${roles.target} does not allow (${targetValues.map((v) => JSON.stringify(v)).join(", ")})`,
    );
    return;
  }

  // An array's element, which the old comparison never looked at — so every
  // nested shape passed regardless of what it contained.
  if (target.items && source.items) {
    compare(
      beneath(sourceSide, source.items as Record<string, any>, "items"),
      beneath(targetSide, target.items as Record<string, any>, "items"),
      scope.everySourceValue && source.maxItems === 1 ? `${path}[0]` : `${path}[]`,
      scope,
      lookup,
      seen,
      open,
      roles,
      beneathTypeArgument,
      fillsDefaults,
    );
  }

  const targetRequired: string[] = Array.isArray(target.required) ? target.required : [];
  const sourceProps: Record<string, any> = source.properties ?? {};
  const targetProps: Record<string, any> = target.properties ?? {};
  // A member the source always carries where the target forbids it: by a
  // `false` schema, or — where the target refuses what it does not name — by a
  // closed object naming no such member.
  const closed = scope.refusesUndeclared && target.additionalProperties === false && target.patternProperties === undefined;
  const sourceRequired = (Array.isArray(source.required) ? (source.required as unknown[]) : []).filter((field): field is string => typeof field === "string");
  // A type argument's value is held to no contract, so only what it always is
  // decides it.
  const everyValue = scope.everySourceValue && !beneathTypeArgument;
  const carried = everyValue
    ? [...new Set([...sourceRequired, ...Object.keys(sourceProps).filter((field) => sourceProps[field] !== false)])]
    : sourceRequired;
  for (const field of carried) {
    if (targetProps[field] === false || (closed && !Object.hasOwn(targetProps, field))) {
      issues.push(`${path}/${field}: ${everyValue ? "named in" : "always present in"} ${roles.source} but not allowed by ${roles.target}`, member(field, carrying));
    }
  }
  const optional = scope.refusesUndeclared
    ? carried.filter((field) => field in sourceProps && Object.hasOwn(targetProps, field) && !targetRequired.includes(field))
    : [];
  for (const field of [...targetRequired, ...optional]) {
    if (!(field in sourceProps)) {
      // Only when the source describes an object at all: a schema with no
      // `properties` is saying nothing about its shape, not saying it is empty.
      if (source.properties === undefined) continue;
      // A member whose own schema declares a default is filled before the value
      // is validated, so its absence is no conflict.
      if (fillsDefaults && declaresOwnDefault(targetProps[field])) continue;
      issues.push(`${path}/${field}: required by ${roles.target} but missing from ${roles.source}`, member(field, lacking));
      continue;
    }
    const srcProp = sourceProps[field];
    const tgtProp = targetProps[field];
    if (
      everyValue &&
      targetRequired.includes(field) &&
      !sourceRequired.includes(field) &&
      !declaresOwnDefault(srcProp) &&
      !(fillsDefaults && declaresOwnDefault(tgtProp))
    ) {
      issues.push(`${path}/${field}: required by ${roles.target} but optional in ${roles.source}`, member(field, lacking));
    }
    if (tgtProp && srcProp) {
      compare(
        beneath(sourceSide, srcProp, "properties", field),
        beneath(targetSide, tgtProp, "properties", field),
        `${path}/${field}`,
        scope,
        lookup,
        seen,
        open,
        roles,
        beneathTypeArgument,
        fillsDefaults,
      );
    }
  }
}

/** The conflict a union is, each of its alternatives failing with the conflicts
 *  `found` holds beside it — none where every admitted value has to be taken and
 *  no single one is refused by them all. */
export function unionConflict(union: UnionTerm, found: readonly (readonly CompatibilityConflict[])[]): CompatibilityConflict | undefined {
  const conflicts = found.flat();
  const message = `${union.path}: no alternative matches — ${[...new Set(conflicts.map((conflict) => conflict.message))].join("; ")}`;
  if (conflicts.every((conflict) => !conflict.refuses)) return { message, beneathTypeArgument: union.beneathTypeArgument };
  const path = union.path === "/" ? "" : union.path;
  const refuses = refusedByUnion(
    union.alternatives.map(({ source }, index) => ({ source, refuses: found[index]!.map((conflict) => conflict.refuses ?? carrying(path)) })),
    path,
    union.source,
  );
  return refuses && { message, beneathTypeArgument: union.beneathTypeArgument, refuses };
}

/** Whether `source` / `target` is a pair `lookup` defers — a named shape on
 *  either side — recording it in `scope` when it is. */
function deferred(
  source: CompatSide,
  target: CompatSide,
  path: string,
  scope: JudgeScope,
  lookup: CompatLookup,
  beneathTypeArgument: boolean,
  fillsDefaults: boolean,
): boolean {
  if (!lookup.defers) return false;
  const pairSide = (side: CompatSide): PairSide => {
    const named = lookup.defers!(side.node);
    return named ? { named: true, holder: side, target: named.target, pointer: named.pointer } : { named: false, side };
  };
  const left = pairSide(source);
  const right = pairSide(target);
  if (!left.named && !right.named) return false;
  const pair: DeferredPair = { source: left, target: right, path, order: orderIn(scope), beneathTypeArgument, fillsDefaults, under: scope.under };
  scope.pairs.push(pair);
  scope.deferred.push(pair);
  return true;
}

const X_TELO_TYPE_KEY = "x-telo-type";

/** Whether a member's own schema declares a `default` — read where a validator
 *  filling defaults reads it: beside a `$ref`, never on the node it names. */
function declaresOwnDefault(property: unknown): boolean {
  return !!property && typeof property === "object" && "default" in (property as object);
}

/**
 * The JSON types a node declares, or with no `type` the types of its listed
 * values; empty when it says too little to judge. A listed integer is read as a
 * `number` on the receiving side, since a source declared `number` may hold it.
 */
function declaredJsonTypes(schema: Record<string, any>, receiving: boolean): string[] {
  if (schema.type !== undefined) return writtenJsonTypes(schema);
  const listed = literalJsonTypes(schema);
  return receiving ? [...new Set(listed.map((type) => (type === "integer" ? "number" : type)))] : listed;
}

/** The JSON types a node's `type` keyword names, one or a list. */
function writtenJsonTypes(schema: Record<string, any>): string[] {
  const written: unknown[] = Array.isArray(schema.type) ? schema.type : [schema.type];
  return written.filter((type): type is string => typeof type === "string");
}

/** The values a node allows when it lists them (`const`, `enum`), or undefined. */
function allowedValues(schema: Record<string, any>): unknown[] | undefined {
  if ("const" in schema) return [schema.const];
  return Array.isArray(schema.enum) ? schema.enum : undefined;
}

function sameJson(a: unknown, b: unknown): boolean {
  return a === b || canonicalJson(a) === canonicalJson(b);
}

export { formatAjvErrors, formatSingleError } from "./schema-error-report.js";
export type { SchemaIssue } from "./schema-error-report.js";

/** Resolves a JSON Pointer (RFC 6901, must start with "/") into a schema object.
 *  Returns undefined when any segment along the path is missing or not an object. */
export function navigateJsonPointer(schema: unknown, pointer: string): unknown {
  const segments = pointer.split("/").slice(1); // drop leading empty string from "/"
  let current: unknown = schema;
  for (const seg of segments) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[seg];
  }
  return current;
}

/** Navigate a JSON Schema following a CEL site's concrete path (`port`,
 *  `routes[0].handler.when`, `tokens["font.body"]`): a key navigates
 *  `properties`, an index `items`. Stops and returns the current node when a
 *  union type (`anyOf`/`oneOf`) is reached. Returns `undefined` if any segment
 *  cannot be resolved. */
export function navigateSchemaToExprPath(
  schema: Record<string, any>,
  path: string,
): Record<string, any> | undefined {
  const keys = parseConcretePath(path);
  if (!keys) return undefined;
  let current: Record<string, any> = schema;
  for (const key of keys) {
    if (!current || typeof current !== "object") return undefined;
    if (current.anyOf || current.oneOf) return current;
    if (typeof key === "number") {
      if (!current.items) return undefined;
      current = current.items as Record<string, any>;
      continue;
    }
    const props = current.properties as Record<string, any> | undefined;
    if (!props || !Object.hasOwn(props, key)) return undefined;
    current = props[key] as Record<string, any>;
  }
  return current;
}

/**
 * Every `json`-represented value type's CEL brand → the primitive it refines.
 *
 * A brand is a nominal type the analyzer registers (see cel-environment.ts) so
 * structurally-identical values (a `Telo.TcpPort` and a `Telo.UdpPort` are both
 * integers) stay distinct for static wiring checks. Brands carry no runtime
 * effect — the value flows as its base type.
 *
 * DERIVED from the value-type vocabulary, never hand-written: a new brand is a
 * new entry file, and a table here would be a second place to edit that could
 * silently disagree with the one the runtime reads.
 */
export const VALUE_BRAND_BASE: Record<string, string> = valueBrandBases();

/** Read a `json`-represented value type's brand off a schema, or undefined.
 *  An `instance` type is not a brand — it replaces the JSON layer rather than
 *  refining it, so it carries its binding's CEL type instead — and neither is a
 *  `json` type declaring its own `celType`. */
export function brandOfSchema(schema: Record<string, any> | undefined): string | undefined {
  const entry = valueTypeOf(schema);
  return entry && entry.representation === "json" && entry.celType === undefined
    ? entry.name
    : undefined;
}

/** Map a JSON Schema type annotation to a CEL type string. */
export function jsonSchemaToCelType(schema: Record<string, any> | undefined): string {
  if (!schema || typeof schema !== "object") return "dyn";
  // A declared value type IS the type — for an `instance` representation it is
  // the only thing that says so, since bytes and streams have no JSON Schema
  // type at all. Before the three annotations were unified, a byte slot's
  // expression typed as `dyn` because nothing here consulted `x-telo-binary`.
  const entry = valueTypeOf(schema);
  if (entry) return celTypeOfValueType(entry);
  if (schema.anyOf || schema.oneOf || schema.allOf) return "dyn";
  if (Array.isArray(schema.type)) return "dyn";
  switch (schema.type) {
    case "integer":
      return "int";
    case "number":
      return "double";
    case "string":
      return "string";
    case "boolean":
      return "bool";
    case "array":
      return "list";
    case "object":
      return "map";
    case "null":
      return "null";
  }
  if (schema.properties) return "map";
  if (schema.items) return "list";
  return "dyn";
}

/** CEL's own primitives, as a declared name spells each. */
const PRIMITIVE_NAMES: ReadonlySet<string> = new Set<PrimitiveName>(["int", "uint", "double", "bool", "string", "bytes", "null", "type", "timestamp", "duration"]);

/** The CEL types an `instance` value carries, one per binding, as each binding declares it. */
const INSTANCE_ROOTS: readonly CelRoot[] = Object.values(VALUE_TYPE_BINDINGS).map((binding) => declaredRoot(binding.celType));

/** The JSON types of a node's `const` / `enum` values; empty when it lists none. */
function literalJsonTypes(schema: Record<string, any>): string[] {
  const values: unknown[] =
    "const" in schema ? [schema.const] : Array.isArray(schema.enum) ? schema.enum : [];
  const types = new Set<string>();
  for (const value of values) {
    if (value === null) types.add("null");
    else if (Array.isArray(value)) types.add("array");
    else if (typeof value === "number") types.add(Number.isInteger(value) ? "integer" : "number");
    else types.add(typeof value);
  }
  return [...types];
}

/**
 * Whether a CEL type is compatible with a JSON Schema type constraint, judged whole and read
 * from the type itself: a union satisfies the slot where every member does, and so does a
 * list's element; a map's value, the join of its entries', where some member does; a list's
 * element against the slot's `items`, a map's value against its `additionalProperties` and
 * every property it requires, recursively. A part the slot declares through a reference, or
 * the type leaves `dyn`, says nothing.
 */
export function celValueTypeSatisfiesJsonSchema(type: CelType, schema: Record<string, any>): boolean {
  if (type.kind === "union") return type.members.every((member) => celValueTypeSatisfiesJsonSchema(member, schema));
  if (!holdsUnionPart(type)) return celTypeFitsJsonSchema(type, schema);
  const branches = valueTypeOf(schema) === undefined ? unionBranchesOverBase(schema) : undefined;
  if (branches) return branches.some((branch) => celValueTypeSatisfiesJsonSchema(type, branch));
  if (!celRootSatisfies(celRootOf(type), schema)) return false;
  const holds = (part: CelType, slot: unknown): boolean =>
    !slot ||
    typeof slot !== "object" ||
    Array.isArray(slot) ||
    typeof (slot as Record<string, any>).$ref === "string" ||
    celValueTypeSatisfiesJsonSchema(part, slot as Record<string, any>);
  if (type.kind === "list") return holds(type.element, schema.items);
  if (type.kind !== "map") return true;
  // A map's value type joins every entry's, so which member a key holds is not
  // known: a member fitting is enough for the entries it may stand for.
  const holdsEntry = (slot: unknown): boolean =>
    type.value.kind === "union" ? type.value.members.some((member) => holds(member, slot)) : holds(type.value, slot);
  if (!holdsEntry(schema.additionalProperties)) return false;
  const required: unknown[] = Array.isArray(schema.required) ? schema.required : [];
  return required.every(
    (key) =>
      typeof key !== "string" ||
      declaresOwnDefault(schema.properties?.[key]) ||
      holdsEntry(schema.properties?.[key]),
  );
}

/** {@link celValueTypeSatisfiesJsonSchema} over a type holding no union in a list's element or a map's value. */
function celTypeFitsJsonSchema(type: CelType, schema: Record<string, any>): boolean {
  const root = celRootOf(type);
  const args = celTypeArguments(type);
  if (args.length === 0) return celRootSatisfies(root, schema);
  const branches = valueTypeOf(schema) === undefined ? unionBranchesOverBase(schema) : undefined;
  if (branches) return branches.some((branch) => celTypeFitsJsonSchema(type, branch));
  if (!celRootSatisfies(root, schema)) return false;
  const holds = (part: CelType | undefined, slot: unknown): boolean =>
    part === undefined ||
    part.kind === "dyn" ||
    !slot ||
    typeof slot !== "object" ||
    Array.isArray(slot) ||
    typeof (slot as Record<string, any>).$ref === "string" ||
    celTypeFitsJsonSchema(part, slot as Record<string, any>);
  if (root.kind === "list") return holds(args[0], schema.items);
  if (root.kind === "map") {
    const value = args[1];
    if (!holds(value, schema.additionalProperties)) return false;
    const required: unknown[] = Array.isArray(schema.required) ? schema.required : [];
    return required.every(
      (key) =>
        typeof key !== "string" ||
        declaresOwnDefault(schema.properties?.[key]) ||
        holds(value, schema.properties?.[key]),
    );
  }
  return true;
}

/**
 * A type's root as the slot rules read it, from the type itself: its kind, and a primitive's
 * or a named type's own name. An unnamed record is a map with named keys; a union, a type
 * parameter or anything else no rule knows is `other`.
 */
type CelRoot =
  | { readonly kind: "dyn" | "list" | "map" | "optional" | "other" }
  | { readonly kind: "primitive"; readonly name: PrimitiveName }
  | { readonly kind: "named"; readonly name: string };

function celRootOf(type: CelType): CelRoot {
  switch (type.kind) {
    case "dyn":
    case "list":
    case "map":
    case "optional":
      return { kind: type.kind };
    case "primitive":
      return { kind: "primitive", name: type.name };
    case "nominal":
      return { kind: "named", name: type.name };
    case "record":
      return type.name === undefined ? { kind: "map" } : { kind: "named", name: type.name };
    default:
      return { kind: "other" };
  }
}

/** A type's arguments: a container's members, a named type's arguments. */
function celTypeArguments(type: CelType): readonly CelType[] {
  switch (type.kind) {
    case "list":
      return [type.element];
    case "map":
      return [type.key, type.value];
    case "optional":
      return [type.value];
    case "nominal":
      return type.args;
    default:
      return [];
  }
}

/**
 * The root of a type a value-type entry DECLARES by name — read as the type-expression
 * grammar reads a name: a container's kind, CEL's own primitives and well-known types, then a
 * named type.
 */
function declaredRoot(name: string): CelRoot {
  if (name === "dyn" || name === "list" || name === "map" || name === "optional") return { kind: name };
  const wellKnown = WELL_KNOWN_TYPE_NAMES[name];
  if (wellKnown) return { kind: "primitive", name: wellKnown };
  if (PRIMITIVE_NAMES.has(name)) return { kind: "primitive", name: name as PrimitiveName };
  return { kind: "named", name };
}

function sameRoot(left: CelRoot, right: CelRoot): boolean {
  return left.kind === right.kind && ("name" in left ? left.name === (right as { name: string }).name : true);
}

function isPrimitiveRoot(root: CelRoot, name: PrimitiveName): boolean {
  return root.kind === "primitive" && root.name === name;
}

/**
 * Whether a type's root, read from the type, is one the schema's type admits; a union's where
 * every member's is, as a union passes where every member does.
 */
export function celRootTypeSatisfiesJsonSchema(type: CelType, schema: Record<string, any>): boolean {
  if (type.kind === "union") return type.members.every((member) => celRootTypeSatisfiesJsonSchema(member, schema));
  return celRootSatisfies(celRootOf(type), schema);
}

/** Whether a value of the type is text: a string, or a brand over one — read from the type. */
export function celTypeIsText(type: CelType): boolean {
  const root = celRootOf(type);
  if (isPrimitiveRoot(root, "string")) return true;
  const base = root.kind === "named" ? VALUE_BRAND_BASE[root.name] : undefined;
  return base !== undefined && isPrimitiveRoot(declaredRoot(base), "string");
}

/** Whether a list's element or a map's value is, or holds, a union. */
function holdsUnionPart(type: CelType): boolean {
  if (type.kind === "union") return true;
  if (type.kind === "list") return holdsUnionPart(type.element);
  if (type.kind === "map") return holdsUnionPart(type.value);
  return false;
}

/** A union node's alternatives, each read over the union's shared base
 *  ({@link branchOverBase}); undefined when the node is not a union. */
function unionBranchesOverBase(schema: Record<string, any>): Record<string, any>[] | undefined {
  if (!unionBranches(schema)) return undefined;
  const key = schema.anyOf != null ? "anyOf" : "oneOf";
  return (schema[key] as unknown[])
    .filter((branch): branch is Record<string, any> => !!branch && typeof branch === "object")
    .map((branch) => branchOverBase(schema, key, branch));
}

function celRootSatisfies(root: CelRoot, schema: Record<string, any>): boolean {
  if (root.kind === "dyn") return true;
  // A union is a CHOICE, satisfied by satisfying any branch — split BEFORE a
  // brand degrades to its base, or a `Telo.HostPath` source would reach the
  // host-path branch as a plain string and be refused by the one branch it fits.
  // Distributed for the same reason `compare` does it: accepting every union
  // outright turns the check off for exactly the slots that admit more than one
  // shape, and those are the ones where the branches carry the information.
  const branches = valueTypeOf(schema) === undefined ? unionBranchesOverBase(schema) : undefined;
  if (branches) return branches.some((branch) => celRootSatisfies(root, branch));
  // Nominal value brands: when the expression's type is a recognized brand,
  // a branded consuming field must match exactly (a UdpPort wired into a
  // TcpPort-branded field is the error we want). An unbranded field accepts
  // the brand as its base type — gradual typing, so a TcpPort flows freely
  // into a plain integer field. (A plain integer into a branded field is also
  // allowed: only a *conflicting* brand is rejected.)
  const sourceBase = root.kind === "named" ? VALUE_BRAND_BASE[root.name] : undefined;
  if (sourceBase && root.kind === "named") {
    const fieldBrand = brandOfSchema(schema);
    if (fieldBrand) return fieldBrand === root.name;
    root = declaredRoot(sourceBase);
  } else if (valueTypeOf(schema)?.fromHost !== undefined) {
    // The one brand that is not gradual: a host path is made by anchoring
    // (a host-path variable, `!module-path`, `.join` on one), so a plain string
    // is not one however it was built.
    return false;
  }
  // An `instance` slot holds exactly its binding's value, so at a non-live one an
  // expression of any other concrete CEL type is a mismatch — the assertion would
  // refuse it at dispatch. A live slot is exempt from validation there, so it
  // keeps the permissive reading, whatever the expression's type.
  const slotEntry = valueTypeOf(schema);
  const liveSlot = slotEntry?.representation === "instance" && slotEntry.live === true;
  if (slotEntry?.representation === "instance") {
    if (sameRoot(declaredRoot(celTypeOfValueType(slotEntry)), root)) return true;
    // Text stands where the type admits it, read through its encoding at creation.
    if (slotEntry.acceptsText !== undefined && isPrimitiveRoot(root, "string")) return true;
    if (!liveSlot) return false;
  }
  // And the reverse: an instance's CEL type is no JSON type, so it satisfies no
  // slot that declares one. Derived from the binding table, so a new instance
  // type needs no row here.
  if (
    INSTANCE_ROOTS.some((instance) => sameRoot(instance, root)) &&
    (schema.type !== undefined || (slotEntry !== undefined && !liveSlot))
  ) {
    return false;
  }
  // `allOf` is a conjunction and says too little to judge from a single CEL type.
  if (schema.allOf) return true;
  // A `const` / `enum` with no `type` still says what its values are.
  const schemaTypes: string[] = schema.type
    ? Array.isArray(schema.type)
      ? schema.type
      : [schema.type]
    : literalJsonTypes(schema);
  if (schemaTypes.length === 0) return true;
  const compatibleWith = jsonTypesOf(root);
  if (!compatibleWith) return true; // unknown CEL type — don't flag
  return compatibleWith.some((t) => schemaTypes.includes(t));
}

/** The JSON types a CEL type's root stands for, read from its kind and primitive; nothing for one no JSON type is. */
function jsonTypesOf(root: CelRoot): readonly string[] | undefined {
  if (root.kind === "list") return ["array"];
  if (root.kind === "map") return ["object"];
  if (root.kind !== "primitive") return undefined;
  switch (root.name) {
    case "int":
    case "uint":
      return ["integer", "number"];
    case "double":
      return ["number"];
    case "string":
      return ["string"];
    case "bool":
      return ["boolean"];
    case "null":
      return ["null"];
    default:
      return undefined;
  }
}

/** Return a literal placeholder value of the correct schema type for AJV. */
/** A number inside the schema's declared bounds. The placeholder stands in for a
 *  value only known at runtime, so its single job is to be ACCEPTABLE — a bare 0
 *  into an `exclusiveMinimum: 0` field (a scale, a positive dimension) would
 *  report a violation against a value the author never wrote. Bounds are read in
 *  the order that pins the value: an inclusive minimum is usable as-is, an
 *  exclusive one needs a step past it, and a wholly-negative range needs the
 *  maximum end instead. */
function numericPlaceholder(schema: Record<string, any>): number {
  const isInteger = schema.type === "integer";
  // One step past an exclusive bound. Integral for both `integer` and `number`:
  // any value inside the band will do, and a whole number is inside it whenever
  // a fractional one is (the narrow-band case below handles when it is not).
  const step = 1;
  if (typeof schema.minimum === "number") return schema.minimum;
  if (typeof schema.exclusiveMinimum === "number") {
    const candidate = schema.exclusiveMinimum + step;
    if (typeof schema.maximum === "number" && candidate > schema.maximum) {
      // A narrow band (0 < x <= 0.5) has no integral step; take the midpoint,
      // which the band's own definition guarantees is inside it.
      return isInteger ? schema.maximum : (schema.exclusiveMinimum + schema.maximum) / 2;
    }
    return candidate;
  }
  if (typeof schema.maximum === "number" && schema.maximum < 0) return schema.maximum;
  if (typeof schema.exclusiveMaximum === "number" && schema.exclusiveMaximum <= 0) {
    return schema.exclusiveMaximum - step;
  }
  return 0;
}

/** The constraints a placeholder must satisfy, folded across `allOf` branches.
 *  Inheritance between types is expressed by intersecting `allOf`, so a bound a
 *  parent declared lives in a branch rather than on the property itself — a
 *  placeholder that reads only the top level would violate it and report against
 *  a value the author never wrote. The tightest bound wins, which is what the
 *  intersection means. */
function foldedConstraints(
  schema: Record<string, any>,
  root: Record<string, any>,
  build: StandInBuild,
  open: ReadonlySet<string>,
): Record<string, any> {
  const branches = Array.isArray(schema.allOf) ? (schema.allOf as Record<string, any>[]) : [];
  if (branches.length === 0) return schema;
  const out: Record<string, any> = { ...schema };
  for (const branch of branches) {
    if (!branch || typeof branch !== "object") continue;
    const entered = enterStandInNode(branch, root, build, open);
    const folded = foldedConstraints(entered.schema, entered.root, build, entered.open);
    for (const key of ["minimum", "exclusiveMinimum", "minLength", "minItems"] as const) {
      if (typeof folded[key] === "number" && (typeof out[key] !== "number" || folded[key] > out[key])) {
        out[key] = folded[key];
      }
    }
    for (const key of ["maximum", "exclusiveMaximum"] as const) {
      if (typeof folded[key] === "number" && (typeof out[key] !== "number" || folded[key] < out[key])) {
        out[key] = folded[key];
      }
    }
    if (out.type === undefined && folded.type !== undefined) out.type = folded.type;
    if (out.enum === undefined && folded.enum !== undefined) out.enum = folded.enum;
    if (out.format === undefined && folded.format !== undefined) out.format = folded.format;
    if (out.default === undefined && folded.default !== undefined) out.default = folded.default;
    if (!("const" in out) && "const" in folded) out.const = folded.const;
    // A list's items and a union's alternatives keep the document they were
    // declared in, as a member does.
    const from = (node: unknown) => {
      if (node && typeof node === "object" && !build.foreign.has(node)) build.foreign.set(node, entered.root);
    };
    if (out.items === undefined && folded.items !== undefined) {
      from(folded.items);
      out.items = folded.items;
    }
    if (!unionBranches(out)) {
      const branches = unionBranches(folded);
      branches?.forEach(from);
      if (branches) out[folded.anyOf ? "anyOf" : "oneOf"] = branches;
    }
    if (folded.required) {
      out.required = [...new Set([...(out.required ?? []), ...folded.required])];
    }
    if (folded.properties) {
      // A member folded in keeps the document it was declared in.
      for (const member of Object.values(folded.properties)) {
        if (member && typeof member === "object" && !build.foreign.has(member)) {
          build.foreign.set(member, entered.root);
        }
      }
      out.properties = { ...folded.properties, ...(out.properties ?? {}) };
    }
  }
  return out;
}

/** Where the schema a stand-in is built from resolves its references. */
export interface StandInOptions {
  /** The document the schema's own `#/…` references resolve against. Defaults
   *  to the schema itself. */
  root?: Record<string, any>;
  /** Resolves a named shape (`telo:<module>/<Type>`) to its schema. */
  external?: ExternalSchemaResolver;
}

/** One stand-in build: the resolver, and the document of every member folded in
 *  from another one — an `allOf` branch that names a shape contributes members
 *  whose own `#/…` references are relative to that shape. */
interface StandInBuild {
  external?: ExternalSchemaResolver;
  foreign: WeakMap<object, Record<string, any>>;
  /** Numbers the documents met, so a `#/…` reference is identified with the
   *  document it is relative to. */
  documents: WeakMap<object, number>;
  documentCount: number;
}

const standInBuild = (external?: ExternalSchemaResolver): StandInBuild => ({
  external,
  foreign: new WeakMap(),
  documents: new WeakMap(),
  documentCount: 0,
});

/** What a reference names, as a key: a named shape by its id, a document-local
 *  pointer with its document. Keyed on the reference rather than on the schema
 *  it resolves to, so termination does not rest on a resolver returning the
 *  same object twice. */
function referenceKey(ref: string, root: Record<string, any>, build: StandInBuild): string {
  if (!ref.startsWith("#")) return ref;
  let document = build.documents.get(root);
  if (document === undefined) {
    document = build.documentCount++;
    build.documents.set(root, document);
  }
  return `${document}${ref}`;
}

/**
 * The node a stand-in is built from: `schema` with its reference followed, and
 * the document the result's own `#/…` references resolve against — the base
 * travels with the schema, as it does for the substitution walk.
 *
 * A reference already open on this descent stands in as undescribed, which is
 * what ends a shape that contains itself.
 */
function enterStandInNode(
  schema: Record<string, any>,
  root: Record<string, any>,
  build: StandInBuild,
  open: ReadonlySet<string>,
): { schema: Record<string, any>; root: Record<string, any>; open: ReadonlySet<string> } {
  let node = { schema, root };
  let seen = open;
  while (typeof node.schema.$ref === "string") {
    const target = resolveRefIn(node.schema, node.root, build.external);
    if (target.schema === node.schema) break;
    const key = referenceKey(node.schema.$ref, node.root, build);
    if (seen.has(key)) return { schema: {}, root: node.root, open: seen };
    seen = new Set(seen).add(key);
    node = target;
  }
  return { ...node, open: seen };
}

/** The stand-in for a CEL leaf at a slot of a type declaring members: the binding's
 *  own stand-in with every member an argument binds standing in as that argument
 *  admits, so the stand-in satisfies the slot's assertion as the binding's does. */
function membersPlaceholder(schema: Record<string, any>): unknown | undefined {
  const slot = membersSlotOf(schema);
  if (!slot) return undefined;
  const base = slot.binding.placeholder?.();
  if (base === undefined) return undefined;
  const members: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const parameter of slot.entry.parameters) {
    if (parameter.member === undefined || slot.args[parameter.name] === undefined) continue;
    if (memberForbidden(slot, parameter.member)) {
      delete members[parameter.member];
      continue;
    }
    members[parameter.member] = celPlaceholderForSchema(memberSlotSchema(slot, parameter.member)!);
  }
  const built = slot.codec.compose(members);
  return "value" in built ? built.value : base;
}

/** The stand-in for a CEL leaf at a `live` slot. Static analysis asserts a live
 *  type like any instance type (a literal can never be one), so the leaf's
 *  stand-in has to satisfy the binding's own assertion — which the BINDING
 *  builds, being the only place that knows what the value is. */
function liveValuePlaceholder(schema: Record<string, any>): unknown | undefined {
  const entry = readValueTypeSlot(schema)?.entry;
  if (!entry?.live || entry.representation !== "instance") return undefined;
  return VALUE_TYPE_BINDINGS[entry.binding!]?.placeholder?.();
}

/**
 * A value the schema accepts, standing in for one only known at runtime.
 *
 * A node that NAMES its shape — a named shape, a document-local `#/…` pointer —
 * is resolved before anything is built from it, at every descent: the node
 * itself, a list's items, a required member, a union branch, a folded `allOf`
 * branch. Building from the reference as written reads a described value as
 * undescribed and yields `null`, which the shape then rejects.
 */
export function celPlaceholderForSchema(
  rawSchema: Record<string, any>,
  options: StandInOptions = {},
): unknown {
  return standIn(rawSchema, options.root ?? rawSchema, standInBuild(options.external), new Set());
}

function standIn(
  rawSchema: Record<string, any>,
  base: Record<string, any>,
  build: StandInBuild,
  open: ReadonlySet<string>,
): unknown {
  const node = enterStandInNode(rawSchema, build.foreign.get(rawSchema) ?? base, build, open);
  const schema = foldedConstraints(node.schema, node.root, build, node.open);
  const descend = (child: Record<string, any>) => standIn(child, node.root, build, node.open);
  // An instance-typed slot's placeholder must BE an instance: the same keyword
  // validates statically and at dispatch, so a CEL leaf standing in for a runtime
  // value has to satisfy it. This is what keeps the rule single — a literal is
  // rejected because no YAML literal is a byte buffer, while a value arriving by
  // reference passes. The stand-in comes from the binding table, so a new
  // instance type brings its own rather than adding a branch here; a `live` type
  // declares none, because nothing validates it at dispatch.
  const placeholder = membersPlaceholder(schema) ?? valueTypePlaceholder(schema) ?? liveValuePlaceholder(schema);
  if (placeholder !== undefined) return placeholder;
  // A host path must be absolute, so its stand-in is one; whether the expression
  // really yields an absolute path is only known once it is evaluated.
  if (hostAnchorOf(schema) !== undefined) return "/";
  // A Telo format's grammar is checked wherever a value is validated, so the
  // stand-in for an expression must be in it: the typeless `""` is not a CSS
  // selector. Scoped to the Telo vocabulary; JSON Schema's own formats keep the
  // fallbacks below.
  const format = teloFormatOf(schema);
  if (format !== undefined) return format.standIn;
  // A `json` value type written without a `type:` stands in as its base, so the
  // keyword's range check sees a number rather than nothing.
  const jsonEntry = valueTypeOf(schema);
  if (jsonEntry?.base !== undefined && schema.type === undefined) {
    return descend({ ...node.schema, type: jsonEntry.base });
  }
  // A declared default stands in only when it fits what this node resolves to.
  // A node typed from elsewhere may require what its own default lacks
  // (`default: {}` beside a conjoined type requiring a member), and such a
  // default would be reported against an expression that supplies the member.
  if (
    schema.default !== undefined &&
    fitsStandInConstraints(schema.default, schema, (member, child) =>
      defaultFits(member, child, node.root, build, node.open),
    )
  ) {
    return schema.default;
  }
  // An enum-constrained field needs a placeholder drawn from the enum: the
  // type-based fallbacks below ("" for a string, 0 for a number) satisfy `type`
  // but violate `enum`, so a CEL expression feeding any enum field would report
  // a spurious SCHEMA_VIOLATION against a value the author never wrote. The
  // member chosen is irrelevant — only its acceptability to AJV matters, since
  // the real value is checked at runtime once the expression resolves.
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  if ("const" in schema) return schema.const;
  // A UNION with no `type` of its own. Without this, a whole-field CEL leaf at
  // such a slot gets `null`, which every branch then rejects — so a field
  // declared `anyOf: [array, boolean]` could not be written as an expression at
  // all, while one whose union happens to contain a `live` branch escaped by
  // accident (nothing validates a live value, so `null` passed). The first
  // branch that yields a placeholder wins: the same conservative posture
  // `selectUnionBranch` takes, and enough for AJV, whose question is only
  // whether SOME branch accepts the stand-in.
  if (schema.type === undefined) {
    const branches = unionBranches(schema);
    if (branches) {
      for (const branch of branches) {
        const candidate = descend(branch);
        if (candidate !== null) return candidate;
      }
    }
  }
  switch (schema.type) {
    case "integer":
    case "number":
      return numericPlaceholder(schema);
    case "string":
      // `minLength` is the string analogue of `minimum`: a bare "" into a
      // `minLength: 1` field would report a violation against a value the author
      // never wrote. Any string of the right length will do.
      return typeof schema.minLength === "number" && schema.minLength > 0
        ? "x".repeat(schema.minLength)
        : "";
    case "boolean":
      return false;
    case "array":
      // `minItems` is the array analogue of `minimum` / `minLength`: an empty
      // array into a `minItems: 1` field would report a violation against a
      // value the author never wrote.
      return typeof schema.minItems === "number" && schema.minItems > 0
        ? Array.from({ length: schema.minItems }, () =>
            descend((schema.items ?? {}) as Record<string, any>),
          )
        : [];
    case "object":
      return objectPlaceholder(schema, descend);
    default:
      return null;
  }
}

/** Whether `value` fits the node `rawSchema` names, entered and folded as a
 *  stand-in is built from it — a reference already open reads as undescribed. */
function defaultFits(
  value: unknown,
  rawSchema: Record<string, any>,
  base: Record<string, any>,
  build: StandInBuild,
  open: ReadonlySet<string>,
): boolean {
  const node = enterStandInNode(rawSchema, build.foreign.get(rawSchema) ?? base, build, open);
  const schema = foldedConstraints(node.schema, node.root, build, node.open);
  return fitsStandInConstraints(value, schema, (member, child) =>
    defaultFits(member, child, node.root, build, node.open),
  );
}

/**
 * Whether `value` satisfies the constraints a stand-in is built for at a folded
 * node: its JSON type, `enum` / `const`, numeric bounds, `minLength`,
 * `minItems` and each item, an object's required members and the members its
 * `properties` describe, and — with no `type` — at least one union branch.
 * Anything a stand-in is not built for (`pattern`, JSON Schema's own formats,
 * `not`, conditionals) is not judged, so it never refuses what a validator
 * accepts.
 */
function fitsStandInConstraints(
  value: unknown,
  schema: Record<string, any>,
  fits: (member: unknown, child: Record<string, any>) => boolean,
): boolean {
  const types: unknown[] =
    schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.length > 0 && !types.some((type) => isOfJsonType(value, type))) return false;
  if (Array.isArray(schema.enum) && !schema.enum.some((member) => deepEquals(member, value))) {
    return false;
  }
  if ("const" in schema && !deepEquals(schema.const, value)) return false;
  if (types.length === 0) {
    const branches = unionBranches(schema);
    if (branches && !branches.some((branch) => fits(value, branch))) return false;
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) return false;
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) return false;
    if (typeof schema.maximum === "number" && value > schema.maximum) return false;
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) return false;
    return true;
  }
  if (typeof value === "string") {
    return typeof schema.minLength !== "number" || [...value].length >= schema.minLength;
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) return false;
    const items = schema.items;
    if (!items || typeof items !== "object" || Array.isArray(items)) return true;
    return value.every((item) => fits(item, items as Record<string, any>));
  }
  if (value !== null && typeof value === "object") {
    const held = value as Record<string, unknown>;
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    if (required.some((key) => held[key] === undefined)) return false;
    const properties = (schema.properties ?? {}) as Record<string, unknown>;
    return Object.entries(held).every(([key, member]) => {
      const child = properties[key];
      return !child || typeof child !== "object" || fits(member, child as Record<string, any>);
    });
  }
  return true;
}

function isOfJsonType(value: unknown, type: unknown): boolean {
  switch (type) {
    case "null":
      return value === null;
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" || typeof value === "bigint";
    case "integer":
      return typeof value === "bigint" || (typeof value === "number" && Number.isInteger(value));
    case "array":
      return Array.isArray(value);
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    default:
      return true;
  }
}

/**
 * The stand-in for a tag whose produced type is a constant of the tag
 * (`!interpolate`, `!include-text` always yield a string), placed at `slot`.
 *
 * It is that type's placeholder, so a string tag at an integer slot is still
 * refused — except that text at a Telo format slot stands in as the format's
 * own stand-in, because whether the text is in the grammar is known only once
 * it is produced, exactly as for `!cel`.
 */
export function producedPlaceholder(
  produced: Record<string, any>,
  slot: Record<string, any>,
  options: StandInOptions = {},
): unknown {
  const folded =
    produced.type === "string"
      ? foldedConstraints(slot, options.root ?? slot, standInBuild(options.external), new Set())
      : undefined;
  // Text a tag always builds stands where a value type admits text: it is read through
  // the type's encoding when the resource is created, so it stands in as the value.
  if (folded !== undefined && valueTypeOf(folded)?.acceptsText !== undefined) {
    return membersPlaceholder(folded) ?? valueTypePlaceholder(folded);
  }
  const format = folded !== undefined ? teloFormatOf(folded) : undefined;
  return format !== undefined ? format.standIn : celPlaceholderForSchema(produced);
}

/** An object satisfying the schema's `required` list. A bare `{}` would report
 *  every required property as missing against a value the author never wrote —
 *  the case where a whole map is produced by one expression (`inputs: !cel
 *  "buildRequest(...)"`), which is exactly when the analyzer knows least and
 *  should say least. Members are filled recursively by the same rule, so a
 *  required nested object is satisfied too. */
function objectPlaceholder(
  schema: Record<string, any>,
  standInFor: (member: Record<string, any>) => unknown,
): Record<string, unknown> {
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  if (required.length === 0) return {};
  const properties = (schema.properties ?? {}) as Record<string, Record<string, any>>;
  const out: Record<string, unknown> = {};
  for (const key of required) {
    out[key] = standInFor(properties[key] ?? {});
  }
  return out;
}

/**
 * Resolve a `$ref` — any document-local `#/...` pointer against `root`, and
 * anything else through `external` when a caller supplies one.
 *
 * A named shape is addressed by a registered id (`telo:<module>/<Type>`), which
 * lives in a schema store rather than in this document, so without the hook a
 * walk stops at the reference and treats a described value as undescribed:
 * every CEL leaf under it is handed the schema-unaware `""` placeholder and
 * then rejected against a branch it was never measured against. The caller
 * supplies the store because only the caller has one.
 */
export function resolveRef(
  schema: Record<string, any>,
  root: Record<string, any>,
  external?: ExternalSchemaResolver,
): Record<string, any> {
  return resolveRefIn(schema, root, external).schema;
}

/**
 * {@link resolveRef}, reporting the ROOT the result's own `#/...` references
 * resolve against.
 *
 * Following an external reference enters another document, and a `$ref` inside
 * it is relative to THAT document — which is the whole of how a shape declares
 * its own vocabulary (`anyOf: [{$ref: "#/$defs/Text"}, …]`). Resolving those
 * against the referring document finds nothing, and a walker that then treats
 * the branches as unconstrained accepts every one of them, resolves the union
 * to nothing, and hands the values underneath an untyped stand-in. So the base
 * travels with the schema.
 */
export function resolveRefIn(
  schema: Record<string, any>,
  root: Record<string, any>,
  external?: ExternalSchemaResolver,
): { schema: Record<string, any>; root: Record<string, any> } {
  if (!schema.$ref || typeof schema.$ref !== "string") return { schema, root };
  const target = resolveSchemaReference(schema.$ref, root, external);
  return target ? { schema: target.node, root: target.document } : { schema, root };
}

/** Looks a registered schema up by its `$id`. */
export type ExternalSchemaResolver = (ref: string) => Record<string, any> | undefined;

/** The keys a reference node is made of — what an expansion replaces. */
export const REFERENCE_KEYS: ReadonlySet<string> = new Set(["$ref", "kind", "name", "alias", "indexes"]);

/**
 * A copy of `schema` with every named shape it references — at the root and at
 * any depth — replaced by the shape itself.
 *
 * For the walks that only read `properties` / `items` and follow no reference:
 * CEL member-access checking and null-guard analysis see a `$ref` as a node that
 * says nothing, so a typo below `items: !ref Money` went unreported. A reference
 * already being expanded higher up is left as it is, which is what keeps a
 * recursive shape finite; document-local `#/…` references belong to the document
 * they sit in and are left too.
 */
export function inlineNamedShapes(
  schema: Record<string, any>,
  resolve: ExternalSchemaResolver,
): Record<string, any> {
  const expand = (node: unknown, open: ReadonlySet<string>): unknown => {
    if (Array.isArray(node)) return node.map((item) => expand(item, open));
    if (!node || typeof node !== "object") return node;
    const record = node as Record<string, any>;
    const ref = record.$ref;
    if (typeof ref === "string" && !ref.startsWith("#") && !open.has(ref)) {
      const target = resolveSchemaReference(ref, undefined, resolve)?.node;
      if (target) {
        // The reference's own keys go; a `title` or `description` beside it stays.
        const siblings: Record<string, any> = {};
        for (const [key, value] of Object.entries(record)) {
          if (!REFERENCE_KEYS.has(key)) siblings[key] = value;
        }
        // The inlined node is written where the shape's own is.
        return expand(inheritSchemaPlace({ ...target, ...siblings }, target), new Set(open).add(ref));
      }
    }
    const out: Record<string, any> = {};
    for (const [key, value] of Object.entries(record)) {
      out[key] = key.startsWith("x-telo-") ? value : expand(value, open);
    }
    return inheritSchemaPlace(out, record);
  };
  return liftFragmentDefs(expand(schema, new Set()) as Record<string, any>);
}

/**
 * The `oneOf` / `anyOf` branch a value is written against, when exactly one fits.
 *
 * A union carries no `type` / `properties` / `items` of its own, so a walker that
 * ignores it descends with an empty schema and hands every CEL leaf underneath a
 * `null` placeholder — which then fails every branch and reports a pile of
 * violations against a value that is perfectly valid. Picking the branch first
 * is what lets the leaves be typed.
 *
 * Selection narrows exactly as far as the written data proves a branch cannot
 * validate: its `type` excludes the data's kind; for an object a `required` key
 * is absent (which separates a `{type, text}` part from a `{type, data,
 * mediaType}` one); or a `const` / `enum` pin refuses a literal — the branch's
 * own for a scalar, a member's for an object member written as a literal scalar
 * (so a `type`-tagged union selects by its tag). Pins are read through `$ref`,
 * through a union of pins, through the branch's `allOf` parts and over the
 * union's shared base, and a branch that is itself a union fits when one of its
 * branches does. An expression, a reference, an object or a list at a member is
 * never judged, nor is a member's `type` (it may be read through a plain
 * encoding) or `additionalProperties` (a walker's key set is not the author's
 * alone). If that leaves anything other than exactly one branch, the union is returned unchanged
 * — an ambiguous union is one the analyzer should not resolve on the author's
 * behalf — with one exception, decided by the value itself: where every branch a
 * text or number fits is a value type written in a plain encoding (a duration
 * beside a timestamp), the value is the type of the ONE whose encoding reads it
 * (`"2s"` a duration, RFC 3339 text a timestamp, an integer the type with an
 * integer form). Text two encodings read stays ambiguous. A union beside a shared base (`type` / `properties` of its own)
 * selects the same way and returns the base with the branch merged over it.
 */
export function selectUnionBranch(
  schema: Record<string, any>,
  data: unknown,
  root: Record<string, any>,
  external?: ExternalSchemaResolver,
): Record<string, any> {
  const fits = fittingUnionBranches(schema, data, root, external);
  return fits?.length === 1 ? fits[0]! : schema;
}

/**
 * Every `oneOf` / `anyOf` branch `data` may be written against — each merged
 * over the union's shared base, as {@link selectUnionBranch} returns the one it
 * selects — or `undefined` when `schema` is not a union. More than one entry is
 * an ambiguous union: a walker that must not guess a branch checks against all
 * of them.
 */
export function fittingUnionBranches(
  schema: Record<string, any>,
  data: unknown,
  root: Record<string, any>,
  external?: ExternalSchemaResolver,
): Record<string, any>[] | undefined {
  const unionKey = schema.oneOf !== undefined ? "oneOf" : "anyOf";
  const branches = schema[unionKey] as Record<string, any>[] | undefined;
  if (!Array.isArray(branches) || branches.length === 0) return undefined;

  const kind = Array.isArray(data)
    ? "array"
    : data === null
      ? "null"
      : typeof data === "object"
        ? "object"
        : typeof data === "string"
          ? "string"
          : typeof data === "number"
            ? "number"
            : typeof data === "boolean"
              ? "boolean"
              : undefined;
  if (!kind) return undefined;

  const shared: DeclaredProperties[] = isSchemaRecord(schema.properties)
    ? [{ properties: schema.properties, root }]
    : [];
  const fits = branches
    .map((b) => resolveRefIn(b, root, external))
    .filter((b) => branchFits(b.schema, b.root, data, kind, shared, external, new Set()))
    .map((b) => b.schema);
  const read = encodedReading(fits, data);
  if (read) fits.splice(0, fits.length, read);
  if (schema.type === undefined && schema.properties === undefined) return fits;
  // A discriminated union over a shared base (a step: a `name` beside one of
  // several statement shapes) is the base with the branch's own keys over it.
  const base: Record<string, any> = { ...schema };
  delete base[unionKey];
  return fits.map((branch) => {
    const required = [...(base.required ?? []), ...(branch.required ?? [])];
    return {
      ...base,
      ...branch,
      properties: { ...(base.properties ?? {}), ...(branch.properties ?? {}) },
      ...(required.length > 0 ? { required: [...new Set(required)] } : {}),
    };
  });
}

/** The `properties` a branch inherits, each in the document it was written in. */
interface DeclaredProperties {
  properties: Record<string, any>;
  root: Record<string, any>;
}

type DataKind = "array" | "null" | "object" | "string" | "number" | "boolean";

const isSchemaRecord = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A value the author wrote as a plain scalar — never an expression, a
 *  reference or a decoded instance, each of which is an object here. */
const isLiteralScalar = (value: unknown): value is string | number | boolean | null =>
  value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/**
 * Whether `branch` may validate `data`, judged from the written data alone: its
 * `type`, its `required` keys, and every `const` / `enum` pin it carries over a
 * literal scalar — its own for a scalar, a member's for an object member, both
 * read through the inherited `shared` properties and the branch's `allOf`
 * parts. A branch that is itself a union fits when one of its branches does.
 * `chain` holds the nodes being judged above this one, so a recursive shape
 * is admitted rather than walked again.
 */
function branchFits(
  branch: Record<string, any>,
  root: Record<string, any>,
  data: unknown,
  kind: DataKind,
  shared: readonly DeclaredProperties[],
  external: ExternalSchemaResolver | undefined,
  chain: ReadonlySet<Record<string, any>>,
): boolean {
  if (chain.has(branch)) return true;
  const inner = new Set(chain).add(branch);
  const types = Array.isArray(branch.type) ? branch.type : branch.type ? [branch.type] : [];
  if (types.length > 0 && !types.includes(kind)) return false;
  // The branch's own declaration of a member replaces an inherited one, and a
  // nearer inherited one a further one: the last entry declaring it wins.
  const declaring = isSchemaRecord(branch.properties)
    ? [...shared, { properties: branch.properties, root }]
    : shared;
  if (kind === "object") {
    const members = data as Record<string, unknown>;
    if (Array.isArray(branch.required) && !(branch.required as string[]).every((r) => Object.hasOwn(members, r))) {
      return false;
    }
    // Asked of what is declared, never of each member written: a map of many
    // entries is entered once for each of them.
    const pinned = new Set(declaring.flatMap((entry) => Object.keys(entry.properties)));
    for (const key of pinned) {
      if (!Object.hasOwn(members, key)) continue;
      const value = members[key];
      if (!isLiteralScalar(value)) continue;
      let at: DeclaredProperties | undefined;
      for (const entry of declaring) if (isSchemaRecord(entry.properties[key])) at = entry;
      if (at && literalRefused(at.properties[key], at.root, value, external, new Set())) return false;
    }
  } else if (kind !== "array" && pinRefuses(branch, data)) {
    return false;
  }
  for (const part of Array.isArray(branch.allOf) ? branch.allOf : []) {
    if (!isSchemaRecord(part)) continue;
    const entered = resolveRefIn(part, root, external);
    if (!branchFits(entered.schema, entered.root, data, kind, [], external, inner)) return false;
  }
  const nested = branch.oneOf ?? branch.anyOf;
  if (!Array.isArray(nested) || nested.length === 0) return true;
  return nested.some((sub) => {
    if (!isSchemaRecord(sub)) return true;
    const entered = resolveRefIn(sub, root, external);
    return branchFits(entered.schema, entered.root, data, kind, declaring, external, inner);
  });
}

/** A `const` / `enum` on `schema` itself that `literal` falls outside. */
function pinRefuses(schema: Record<string, any>, literal: unknown): boolean {
  if ("const" in schema && schema.const !== literal) return true;
  return Array.isArray(schema.enum) && !schema.enum.includes(literal);
}

/**
 * Whether the member schema refuses the literal it was written with: a pin it
 * falls outside, read through `$ref`, through a union none of whose branches
 * admits it and through an `allOf` part that refuses it. Nothing else — a
 * member's `type` may be read through a plain encoding, which its own walk
 * decides.
 */
function literalRefused(
  written: Record<string, any>,
  root: Record<string, any>,
  literal: string | number | boolean | null,
  external: ExternalSchemaResolver | undefined,
  chain: ReadonlySet<Record<string, any>>,
): boolean {
  const { schema, root: at } = resolveRefIn(written, root, external);
  if (chain.has(schema)) return false;
  const inner = new Set(chain).add(schema);
  if (pinRefuses(schema, literal)) return true;
  const refusedBy = (sub: unknown) =>
    isSchemaRecord(sub) && literalRefused(sub, at, literal, external, inner);
  if (Array.isArray(schema.allOf) && schema.allOf.some(refusedBy)) return true;
  const union = schema.oneOf ?? schema.anyOf;
  return Array.isArray(union) && union.length > 0 && union.every(refusedBy);
}

/**
 * The one branch whose plain encoding reads `data`, where every fitting branch is
 * a value type with one — otherwise undefined, leaving the fits as they are. A
 * branch of any other shape (a plain `string`, a JSON-based brand) reads text as
 * itself, so a union holding one is never narrowed by encoding.
 */
function encodedReading(fits: Record<string, any>[], data: unknown): Record<string, any> | undefined {
  if (fits.length < 2 || (typeof data !== "string" && typeof data !== "number")) return undefined;
  if (!fits.every((branch) => plainEncodingOf(branch) !== undefined)) return undefined;
  const reading = fits.filter((branch) =>
    typeof data === "string"
      ? plainEncodingOf(branch)!.decode(data) !== undefined
      : decodePlainInteger(branch, data) !== data,
  );
  return reading.length === 1 ? reading[0] : undefined;
}

/** Property schemas from top-level `properties`, `allOf` parts and every `oneOf` / `anyOf` branch. */
export function collectProperties(schema: Record<string, any>): Record<string, any> {
  const props: Record<string, any> = { ...(schema.properties ?? {}) };
  // `allOf` INTERSECTS, so a branch constraining a property constrains the
  // property itself — type inheritance expresses an inherited bound exactly this
  // way (`allOf: [{ properties: { score: { minimum: 10 } } }]`). Merging the
  // branch's constraints into the property is what lets a placeholder for that
  // property be built from the bound the value must actually satisfy; reading
  // only the top level would produce one that violates it.
  for (const sub of (schema.allOf ?? []) as Record<string, any>[]) {
    if (!sub || typeof sub !== "object" || !sub.properties) continue;
    for (const [k, v] of Object.entries(sub.properties as Record<string, any>)) {
      props[k] = k in props ? { ...(props[k] as object), ...(v as object) } : v;
    }
  }
  // `oneOf` / `anyOf` are alternatives, not constraints: a property seen in one
  // branch is contributed only when no branch already declared it.
  for (const sub of schema.oneOf ?? schema.anyOf ?? []) {
    if (sub && typeof sub === "object" && sub.properties) {
      for (const [k, v] of Object.entries(sub.properties as Record<string, any>)) {
        if (!(k in props)) props[k] = v;
      }
    }
  }
  return props;
}

/** The schema of a key `properties` does not declare: the first matching
 *  `patternProperties` entry (a TypeBox record compiles to one), else an object
 *  `additionalProperties`. Shared with the kernel's placeholder walk so both
 *  halves describe a map value the same way. */
export function undeclaredKeySchema(
  schema: Record<string, any>,
  key: string,
): Record<string, any> | undefined {
  const patterns = schema.patternProperties;
  if (patterns && typeof patterns === "object") {
    for (const [pattern, sub] of Object.entries(patterns as Record<string, unknown>)) {
      if (sub && typeof sub === "object" && new RegExp(pattern, "u").test(key)) {
        return sub as Record<string, any>;
      }
    }
  }
  const addl = schema.additionalProperties;
  return addl && typeof addl === "object" ? (addl as Record<string, any>) : undefined;
}

/**
 * What `childOf` reads of the node `schema` for a child of `data`, with the
 * document its references resolve against: the node's own answer, else that of
 * an `allOf` branch reached through a reference or a further `allOf` — a
 * contract typed by `x-telo-value-schema-from` declares every member there.
 * Undescribed where no part answers.
 */
function conjoinedChild(
  schema: Record<string, any>,
  root: Record<string, any>,
  data: unknown,
  external: ExternalSchemaResolver | undefined,
  childOf: (part: Record<string, any>) => unknown,
  met: ReadonlySet<object> = new Set(),
): { schema: Record<string, any>; root: Record<string, any> } {
  const own = childOf(schema);
  if (own && typeof own === "object") return { schema: own as Record<string, any>, root };
  const seen = new Set(met).add(schema);
  for (const branch of Array.isArray(schema.allOf) ? schema.allOf : []) {
    if (!branch || typeof branch !== "object") continue;
    const entered = resolveRefIn(branch as Record<string, any>, root, external);
    const part = selectUnionBranch(entered.schema, data, entered.root, external);
    if (seen.has(entered.schema) || seen.has(part)) continue;
    const reached = conjoinedChild(part, entered.root, data, external, childOf, seen);
    if (Object.keys(reached.schema).length > 0) return reached;
  }
  return { schema: {}, root };
}

/** Everything {@link substituteCelFields} does beyond walking the value.
 *
 *  One object rather than trailing positionals: the resolver is the parameter a
 *  caller most needs and was the LAST of six, so reaching it meant counting
 *  `undefined`s — and a caller that stopped counting one short simply got the
 *  old blind behaviour, silently. Two of them did. */
export interface SubstituteOptions {
  /** Receives every stand-in substituted, by JSON Pointer, with its class and
   *  identity. A stand-in is not what the author wrote, so a caller validating
   *  the result passes this record to the validator, which drops the findings
   *  it excuses (`withoutStandInFindings`). */
  standIns?: StandIns;
  /** JSON Pointer of `data` within the validated root, for `standIns`. */
  pointer?: string;
  /** Resolves a named shape (`telo:<module>/<Type>`) to its schema. Without it
   *  a slot described by one reads as undescribed and every CEL leaf beneath it
   *  is handed the typeless `""` stand-in — which the shape then rejects, so a
   *  perfectly valid expression is reported as a violation. */
  external?: ExternalSchemaResolver;
}

/** Deep-clone `data`, replacing every tagged or compiled value with a stand-in
 *  of the type it will be, so AJV can validate the literal fields. */
export function substituteCelFields(
  data: unknown,
  schema: Record<string, any>,
  rootSchema?: Record<string, any>,
  options: SubstituteOptions = {},
): unknown {
  const { standIns, external } = options;
  const pointer = options.pointer ?? "";
  const base = rootSchema ?? schema;
  const entered = resolveRefIn(schema, base, external);
  const root = entered.root;
  const resolved = selectUnionBranch(entered.schema, data, root, external);

  // `!ref <name>` sentinels are identity markers, not runtime values —
  // schemas that opt into `$ref: "telo://manifest#/$defs/ResourceRef"`
  // (or `anyOf` it alongside other shapes) need the actual sentinel
  // object so AJV validates it against ResourceRefSchema. Collapsing it
  // to a CEL placeholder would either fail the schema (when the slot
  // expects the ResourceRef shape) or mask validation errors (when the
  // slot expects something else entirely).
  if (isRefSentinel(data)) {
    return data;
  }
  // An expression reaches this walk as a tagged sentinel BEFORE `precompileDoc`
  // and as a CompiledValue after — so a caller running under `compile: true`
  // (every `telo run`, unlike `telo check`) must substitute both, or AJV sees a
  // compiled value as a plain object and one manifest means two things
  // depending on which command read it.
  //
  // A tag whose produced type is a CONSTANT of the tag (`!interpolate`,
  // `!include-*`, `!module-path`) stands in as THAT type, so a byte embed at a
  // string slot, or text at an integer slot, is still refused statically; any
  // other expression stands in as the slot asks. The engine is what says which,
  // never a tag name — and a tag its engine resolves now (`!literal`) is no
  // stand-in at all: its value is judged like any literal. The builder is given
  // the resolver and the document this node sits in, so a slot whose items or
  // required members name a shape stands in as that shape.
  const reading = readStandIn(data);
  if (reading?.kind === "value") return reading.value;
  if (reading) {
    standIns?.set(pointer, reading);
    return reading.class === "produced"
      ? producedPlaceholder(reading.produced, resolved, { root, external })
      : celPlaceholderForSchema(resolved, { root, external });
  }
  if (Array.isArray(data)) {
    const items = conjoinedChild(resolved, root, data, external, (part) => part.items);
    const item = resolveRefIn(items.schema, items.root, external);
    return data.map((element, i) =>
      substituteCelFields(element, item.schema, item.root, {
        standIns,
        pointer: `${pointer}/${i}`,
        external,
      }),
    );
  }
  if (data !== null && typeof data === "object") {
    // An instance — a decoded timestamp, a duration, bytes — is a value, not a
    // container. Asked of the value DOMAIN, never of the prototype: a branded CEL
    // value is a PLAIN object, so rebuilding it from its entries drops the symbol
    // its brand lives under and the slot's own assertion then refuses the value
    // this walk produced.
    if (!isCelRecord(data)) return data;
    // An object of members holding an expression is built once the expression is
    // evaluated, so it stands in as the value its members build with each expression
    // standing in as its member — a literal member that cannot stand is then still
    // the slot's refusal, and one an argument constrains is held to it.
    const members = membersSlotOf(resolved);
    const props = members ? memberSlotSchemas(members) : undefined;
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
      const child = props
        ? { schema: (props[k] ?? undeclaredKeySchema(resolved, k) ?? {}) as Record<string, any>, root: undefined }
        : conjoinedChild(resolved, root, data, external, (part) => collectProperties(part)[k] ?? undeclaredKeySchema(part, k));
      result[k] = substituteCelFields(v, child.schema, child.root, {
        standIns,
        pointer: `${pointer}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`,
        external,
      });
    }
    if (members) {
      const stoodIn = new Set(Object.keys(result).filter((k) => readStandIn((data as Record<string, unknown>)[k])?.kind === "stand-in"));
      const built = composeStoodIn(members, result, stoodIn);
      return "value" in built ? built.value : result;
    }
    return result;
  }
  return data;
}
