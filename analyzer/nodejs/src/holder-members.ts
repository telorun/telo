/**
 * `CONTRACT_SLOT_INPUTS_UNDECLARED` — every member a reference slot's HOLDER
 * passes its target must be declared by the target's resolved input contract:
 * the members the slot's `x-telo-ref` `inputType` names, and the member a
 * sibling slot's `outputTo` fills with its own target's output.
 *
 * A slot may accept any kind (`Telo.Executable`), so whether a target takes
 * what its holder hands it is known only at the declaration, where both ends
 * are. The contract is resolved as every call site resolves it — the
 * instance's own `inputType`, then its kind's along `extends`, replacing — and
 * an open contract (or none at all) that does not name the member refuses it
 * too: the target would receive a member it never says it reads. A target
 * whose contract the analysis cannot read — an unresolved kind or target, a
 * reference it cannot follow, a library's kind-only stand-in whose concrete
 * resource the importer supplies — gives no verdict. Neither does a member fed
 * by an `outputTo` whose `alsoReadBy` sibling holds a value: that field reads
 * the output, so a target may ignore it.
 *
 * The member's TYPE is judged elsewhere: an `inputType` member by the call-site
 * check (`CONTRACT_INPUTS_MISMATCH`), a fed one by the `outputTo` comparison at
 * the source.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { DeclarationRequests } from "./declaration-requests.js";
import { slotHolderInputs, type SlotHolderInputs } from "./derived-slots.js";
import type { DefinitionLookup } from "./definition-registry.js";
import { effectiveContractField } from "./extends-resolution.js";
import { analyzerContractScope, resolveContract } from "./invocation-contract.js";
import { holderInputNames } from "./ref-slot.js";
import type { ReachSite } from "./reach-sites.js";
import { isInjectedDeclaration } from "./resource-input.js";
import { isTargetStandIn } from "./target-stand-in.js";
import { isResolvedReference } from "./resolved-reference.js";
import { ROOT_PATH, SharedPaths, resolveSchemaReference, type NamedShapeLookup, type PathId } from "./schema-reference.js";
import { asking, type ConditionJudge, type Judgement } from "./schema-comparison.js";
import { targetLabel, type ReferenceOutputIssue } from "./validate-reference-output.js";
import { pointerSegments } from "./text-slot.js";
import type { CallScopes } from "./validate-step-inputs.js";
import { safeRegExp } from "./value-schema-walk.js";

type Schema = Record<string, any>;

export const HOLDER_MEMBER_UNDECLARED = "CONTRACT_SLOT_INPUTS_UNDECLARED";

const isSchema = (node: unknown): node is Schema => !!node && typeof node === "object" && !Array.isArray(node);

/**
 * Whether `contract` declares the member `name`: under `properties`, by a
 * `patternProperties` pattern, or in any `allOf` / `anyOf` / `oneOf` part,
 * references followed through `lookup`. Undefined where a reference on the way
 * cannot be followed, so nothing is decided.
 */
export function contractDeclaresMember(
  contract: Schema,
  name: string,
  lookup: NamedShapeLookup | undefined,
  document: Schema | undefined = contract,
): boolean | undefined {
  let unread = false;
  const nodes = new SharedPaths<Schema | undefined>();
  const placeOf = (node: Schema, within: Schema | undefined): PathId => nodes.extend(nodes.extend(ROOT_PATH, node), within);
  const seen = new Set<PathId>();
  const pending = [{ node: contract, document }];
  for (let at = pending.pop(); at; at = pending.pop()) {
    let { node, document: within } = at;
    let place = placeOf(node, within);
    const chain = new Set<PathId>();
    while (typeof node.$ref === "string" && !seen.has(place)) {
      seen.add(place);
      chain.add(place);
      const target = resolveSchemaReference(node.$ref, within, lookup);
      if (!target) break;
      node = target.node;
      within = target.document;
      place = placeOf(node, within);
    }
    // A reference named nothing, or its chain closed: followed before, it said so then.
    if (chain.has(place)) unread = true;
    if (seen.has(place)) continue;
    seen.add(place);
    if (isSchema(node.properties) && isSchema(node.properties[name])) return true;
    if (isSchema(node.patternProperties)) {
      for (const pattern of Object.keys(node.patternProperties)) if (safeRegExp(pattern)?.test(name)) return true;
    }
    const parts = (["allOf", "anyOf", "oneOf"] as const).flatMap((key) => (Array.isArray(node[key]) ? (node[key] as unknown[]) : []));
    for (const part of parts.reverse()) if (isSchema(part)) pending.push({ node: part, document: within });
  }
  return unread ? undefined : false;
}

/**
 * A kind's input contract as written, read as the schema it declares and the
 * document its own references resolve in: the `{ kind, schema }` wrapper
 * unwrapped, and a reference to a named shape followed through `lookup`.
 * Undefined where it is no schema read here — a reference that cannot be
 * followed, a wrapper extending another shape — so nothing is decided from it.
 * The one reader of a contract's shape for `passes`, `resolveInputs` and the
 * kernel's registration guard.
 */
export function readInputContract(value: unknown, lookup: NamedShapeLookup | undefined): { node: Schema; document: Schema } | undefined {
  const written = unwrapInputContract(value);
  if (!isSchema(written) || isResolvedReference(written)) return undefined;
  if (typeof written.$ref !== "string") return { node: written, document: written };
  const target = resolveSchemaReference(written.$ref, written, lookup);
  return target ? { node: target.node, document: target.document } : undefined;
}

/** A contract with its `{ kind, schema }` wrapper removed; undefined for a wrapper
 *  extending another shape, whose members are not all written here. */
export function unwrapInputContract(value: unknown): unknown {
  if (!isSchema(value) || typeof value.kind !== "string" || !isSchema(value.schema) || value.type !== undefined || value.properties !== undefined) return value;
  return value.extends === undefined ? unwrapInputContract(value.schema) : undefined;
}

/** Whether a slot kind's input contract, as written, is closed and declares
 *  no member `member` — what refuses a `passes` key at the kind. */
export function closedContractLacks(written: unknown, member: string, lookup?: NamedShapeLookup): boolean {
  const contract = readInputContract(written, lookup);
  return (
    contract !== undefined &&
    contract.node.additionalProperties === false &&
    contractDeclaresMember(contract.node, member, lookup, contract.document) === false
  );
}

/** One member the holder passes, the sibling whose output fills it, and the
 *  field that would read that output too, were it written. */
interface PassedMember {
  readonly member: string;
  readonly from?: string;
  readonly alsoReadBy?: string;
}

/** The members the target of `holder`'s slot must declare, `enclosing` being
 *  the object holding the slot. */
function passedMembers(holder: SlotHolderInputs, enclosing: unknown): PassedMember[] {
  const out: PassedMember[] = holderInputNames(holder).map((member) => ({ member }));
  for (const { member, from, alsoReadBy } of holder.fed) {
    if (out.some((known) => known.member === member)) continue;
    if (alsoReadBy !== undefined && holdsValueAt(enclosing, alsoReadBy)) continue;
    out.push({ member, from, ...(alsoReadBy !== undefined ? { alsoReadBy } : {}) });
  }
  return out;
}

/** Whether `enclosing` holds a value other than null at `pointer`. */
function holdsValueAt(enclosing: unknown, pointer: string): boolean {
  let at = enclosing;
  for (const segment of pointerSegments(pointer) ?? []) at = isSchema(at) ? at[segment] : undefined;
  return at !== undefined && at !== null;
}

/**
 * The members the holder of `site`'s slot passes that its target's resolved
 * input contract does not declare — one issue each, at the slot. Empty when
 * the slot's holder passes nothing, or when the target or its contract cannot
 * be read. `resolveTarget` resolves the reference as written at the site; the
 * named shapes the contract crosses are declared reads.
 */
export function undeclaredHolderMemberIssuesAt(
  manifest: Record<string, any>,
  site: ReachSite,
  types: DeclarationRequests,
  defs: DefinitionLookup,
  aliases: AliasResolver,
  scopes: CallScopes,
  /** How a projected contract's conditional modifier default judges an entry. */
  conditions: ConditionJudge,
  resolveTarget: (reference: Record<string, any>, path?: string) => Record<string, any> | undefined,
): Judgement<ReferenceOutputIssue[]> {
  const holder = slotHolderInputs(site);
  const reference = site.data;
  if (!holder || !isResolvedReference(reference)) return [];
  const target = resolveTarget(reference as Record<string, any>, site.path);
  if (!target || (isInjectedDeclaration(target as ResourceManifest) && !isTargetStandIn(target))) return [];
  const contractScope = analyzerContractScope(defs, aliases, scopes, types, conditions);
  const readingModule = (manifest.metadata as { module?: string } | undefined)?.module;
  const definition = contractScope.resolveIn((reference as Record<string, any>).kind, readingModule) as ResourceDefinition | undefined;
  if (!definition) return [];
  const contract = resolveContract("inputType", target, definition, contractScope)?.schema;
  if (!contract) {
    // A contract written but not resolved is unread, never absent.
    const written = target.inputType ?? effectiveContractField(definition, contractScope.resolveDefinition, "inputType");
    if (written !== undefined && written !== null) return [];
  }
  const label = targetLabel(target);
  // A `passes` member a slot kind's closed contract does not declare is the
  // kind's own refusal (`X_TELO_REF_INVALID_PASSES`), reported once there.
  const refusedAtKind = (member: string, lookup: NamedShapeLookup): boolean =>
    holder.passes !== undefined &&
    Object.hasOwn(holder.passes, member) &&
    site.refs.some(({ slot }) =>
      slot.kinds.some((kind) => {
        const slotKind = contractScope.resolveIn(kind, readingModule) as ResourceDefinition | undefined;
        return closedContractLacks(slotKind ? effectiveContractField(slotKind, contractScope.resolveDefinition, "inputType") : undefined, member, lookup);
      }),
    );
  return asking((ask) => {
    const out: ReferenceOutputIssue[] = [];
    for (const { member, from, alsoReadBy } of passedMembers(holder, site.holder)) {
      if (from === undefined && refusedAtKind(member, ask.shape)) continue;
      if (contract && contractDeclaresMember(contract, member, ask.shape) !== false) continue;
      const how = from === undefined ? "itself" : `from the output of '${from}'`;
      out.push({
        path: site.path,
        message:
          `the slot at '${site.path}' passes '${member}' to ${label} ${how}, but ` +
          (contract
            ? `its input contract declares no member '${member}'`
            : `it declares no input contract, so it declares no member '${member}'`) +
          `. Declare '${member}' in the input contract of ${label}` +
          (alsoReadBy === undefined
            ? `, or reference a resource whose input contract declares it.`
            : `, reference a resource whose input contract declares it, or leave '${from}' out: with nothing written at ` +
              `'${alsoReadBy}', nothing else reads its output.`),
      });
    }
    return out;
  });
}
