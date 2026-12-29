import { joinConcretePath } from "@telorun/sdk";
import { appendConcreteKey } from "@telorun/sdk";
import type { ResourceManifest } from "@telorun/sdk";
import { portValueSchema, readApplicationPorts } from "./application-ports.js";
import {
  APPLICATION_INPUT_BLOCKS,
  readApplicationSourceSlot,
  valueAtKeys,
  type ApplicationInputBlock,
} from "./application-source-slot.js";
import {
  type ApplicationSourceRecord,
  type ApplicationSourceRecords,
  type ChildApplication,
  type ChildApplicationNeed,
} from "./child-application.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { isForwardedDeclaration } from "./forwarded-declaration.js";
import { importFailureCode } from "./import-resolution-diagnostics.js";
import { isKindDocument } from "./kind-declaration.js";
import { isModuleKind } from "./module-kinds.js";
import {
  fieldSupplyFindings,
  quotedNeedType,
  fulfilmentValueFindings,
  wholeForwardRefusals,
  type ForwardedNeed,
} from "./need-table.js";
import { injectedNeedOf, type NeedTypeShape } from "./need-type.js";
import { liftFragmentDefs } from "./manifest-schemas.js";
import { inputValueSchema } from "./residual-schema.js";
import { isResolvedReference } from "./resolved-reference.js";
import { isInjectedDeclaration } from "./resource-input.js";
import type { ScopeSite } from "./scope-address.js";
import { declaringScopeOf, isScopeMemberDeclaration, scopeMemberOf } from "./scope-members.js";
import { isJudgedDeclaration } from "./judged-declaration.js";
import { messageLead } from "./declaration-label.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { declaredInputFindings } from "./validate-import-inputs.js";
import { printedKindOf, quoteKind } from "./kind-spelling.js";
import { isGeneratedDeclaration } from "./generated-name.js";

const SOURCE = "telo-analyzer";

/** What a value supplied to a child application's port is held to — the kernel's;
 *  `0` asks the child's kernel to assign one. */
const PORT_SCHEMA: Record<string, unknown> = { type: "integer", minimum: 0, maximum: 65535 };

const SINGULAR: Record<ApplicationInputBlock, string> = {
  variables: "variable",
  secrets: "secret",
  ports: "port",
  needs: "need",
};

export interface ApplicationInputsScope {
  /** The author schema of `resource`'s kind, resolved in `module`'s scope. */
  authorSchemaOf(resource: ResourceManifest, module: string | undefined): Record<string, any> | undefined;
  /** `kind` canonicalized in `module`'s scope. */
  resolveKind(module: string | undefined, kind: string): string | undefined;
  /** The need type a canonical kind registers, or undefined. */
  needType(kind: string): NeedTypeShape | undefined;
  defs: DefinitionRegistry;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isDeclarationDocument = (m: { kind?: unknown }): boolean =>
  isModuleKind(m.kind as string) || m.kind === "Telo.Import" || isKindDocument(m);

/**
 * A resource running a child application — its kind's schema carries
 * `x-telo-application-source` — held to what that application declares, read
 * from the child the loader loaded at the annotated field: a source that does not
 * resolve, or does not name a `Telo.Application`, with the import-resolution
 * codes at that field; a key of a fed map naming nothing the child declares,
 * `APPLICATION_INPUT_UNDECLARED`; a literal the child's declaration refuses,
 * `SCHEMA_VIOLATION` (or a value type's own code); and a need supplied as a
 * field map held to the type's fields (`NEED_FIELD_UNDECLARED` /
 * `NEED_SLOT_MISMATCH` / `SCHEMA_VIOLATION`), and a generated key or password
 * held to the child need's parameters (`NEED_VALUE_INVALID`). A supply by name
 * is a root supply, so a `supply: root` type takes a field map. A whole `!ref`
 * supplied as a need is `applicationNeedRefFindings`'.
 *
 * Every resource of the entry's own modules is judged — top-level, extracted
 * inline (a step's dispatch target included, its source looked up under the
 * file its outermost holder was written in), or a member of a `with:` scope at
 * any depth. A computed source is not
 * followed; the annotation's strict half requires a literal field, so an
 * expression there is `CEL_IN_NON_EVAL_FIELD`. A set analysed with no
 * `records` holds no child, and is not judged.
 *
 * Browser-safe.
 */
export function validateApplicationInputs(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
  records: ApplicationSourceRecords,
  scope: ApplicationInputsScope,
): AnalysisDiagnostic[] {
  if (Object.keys(records).length === 0) return [];
  const out: AnalysisDiagnostic[] = [];

  /** Every named top-level document by declaring module and name — what an
   *  extraction's `xTeloOrigin` names its holder by. */
  const holders = new Map<string, ResourceManifest>();
  for (const m of manifests) {
    const meta = m.metadata as { name?: unknown; module?: unknown } | undefined;
    if (typeof meta?.name !== "string") continue;
    if (!isScopeMemberDeclaration(m)) {
      holders.set(`${typeof meta.module === "string" ? meta.module : ""}\0${meta.name}`, m);
    }
  }

  const judge = (
    node: ResourceManifest,
    module: string | undefined,
    prefix: string,
    anchor: { resource: { kind: string; name: string }; filePath: string | undefined },
    /** The file the source is resolved against. */
    file: string | undefined,
  ): void => {
    const schema = scope.authorSchemaOf(node, module);
    const slot = schema ? readApplicationSourceSlot(schema) : undefined;
    if (!slot) return;
    const source = (node as Record<string, unknown>)[slot.field];
    if (typeof source !== "string") return;
    const record = file ? records[file]?.[source] : undefined;
    if (!record) return;
    const lead = holderLead(node);
    const at = (path: string) => (joinConcretePath(prefix, path));
    const report = (code: string, message: string, path: string, fix?: unknown, quotedPlace?: unknown) =>
      out.push({
        severity: DiagnosticSeverity.Error,
        code,
        source: SOURCE,
        message,
        data: { ...anchor, path: at(path), ...(fix ? { fix } : {}), ...(quotedPlace ? { quotedPlace } : {}) } as AnalysisDiagnostic["data"],
      });

    if ("failure" in record) {
      reportFailure(record, lead, slot.field, source, report);
      return;
    }
    const child = record.application;
    const declarer = `the application at '${source}'`;
    for (const block of APPLICATION_INPUT_BLOCKS) {
      const keys = slot.feeds[block];
      if (!keys) continue;
      const written = valueAtKeys(node, keys);
      if (!isPlainObject(written)) continue;
      const mapPath = keys.join(".");
      const declared =
        block === "needs" ? new Map(child.needs.map((n) => [n.name, n])) : new Map(Object.entries(child[block]));
      const accepted: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(written)) {
        if (declared.has(key)) {
          accepted[key] = value;
          continue;
        }
        const names = [...declared.keys()];
        report(
          "APPLICATION_INPUT_UNDECLARED",
          `${lead}'${mapPath}.${key}' names no ${SINGULAR[block]} ${declarer} declares — ` +
            (names.length > 0 ? `it declares ${names.map((n) => `'${n}'`).join(", ")}.` : `it declares none.`),
          appendConcreteKey(mapPath, key),
        );
      }
      if (block === "needs") {
        for (const [key, value] of Object.entries(accepted)) {
          judgeNeed(child.needs.find((n) => n.name === key)!, key, value, appendConcreteKey(mapPath, key));
        }
        continue;
      }
      if (Object.keys(accepted).length === 0) continue;
      const properties: Record<string, unknown> = {};
      for (const name of Object.keys(accepted)) {
        properties[name] =
          block === "ports" ? PORT_SCHEMA : inputValueSchema(child[block][name] as Record<string, unknown>);
      }
      const blockSchema = liftFragmentDefs(nestedSchema(keys, { type: "object", properties }));
      const nestedValue = nestedValueOf(keys, accepted);
      for (const finding of declaredInputFindings(
        nestedValue,
        blockSchema,
        scope.defs,
        { lead, declarer },
        Object.keys(accepted).map((name) => [...keys, name]),
      )) {
        report(finding.code, finding.message, finding.path, finding.fix, finding.quotedPlace);
      }
    }

    function judgeNeed(need: ChildApplicationNeed, key: string, value: unknown, path: string): void {
      const shape = need.shape ?? (need.type?.startsWith("Telo.") ? scope.needType(need.type) : undefined);
      if (isResolvedReference(value) || !isPlainObject(value) || !shape || !need.type) return;
      for (const finding of fieldSupplyFindings(value, shape, `${lead}need '${key}'`, need.type, path, need.parameters, undefined, quotedNeedType(need))) {
        report(finding.code, finding.message, finding.path);
      }
    }
  };

  const declaringFile = (m: ResourceManifest, module: string | undefined): string | undefined =>
    declaringFileOf(m, (name) => holders.get(`${module ?? ""}\0${name}`));

  for (const m of manifests) {
    if (!m.kind || isDeclarationDocument(m) || isForwardedDeclaration(m) || isInjectedDeclaration(m)) continue;
    const meta = m.metadata as { name?: unknown; module?: unknown; source?: string } | undefined;
    if (typeof meta?.name !== "string") continue;
    const module = typeof meta.module === "string" ? meta.module : undefined;
    if (module !== undefined && !rootModules.has(module)) continue;
    // A scope member's source is resolved against the file its outermost holder
    // is written in; it is reported at itself, which the analysis moves there.
    let root: ResourceManifest = m;
    for (let member = scopeMemberOf(root); member; member = scopeMemberOf(root)) root = member.holder;
    const file = declaringFile(root, module);
    judge(m, module, "", { resource: { kind: m.kind, name: meta.name }, filePath: root === m ? file : meta.source }, file);
  }
  return out;
}

/** The file `m` was written in: its own, or for an extraction its outermost
 *  holder's, followed through `xTeloOrigin` (`holderNamed` finds a holder by
 *  name in the declaration's module). */
export function declaringFileOf(
  m: ResourceManifest,
  holderNamed: (name: string) => ResourceManifest | undefined,
): string | undefined {
  let current: ResourceManifest | undefined = m;
  for (let member = scopeMemberOf(current); member; member = scopeMemberOf(current)) current = member.holder;
  const seen = new Set<ResourceManifest>();
  while (current && !seen.has(current)) {
    seen.add(current);
    const meta = current.metadata as { source?: unknown; xTeloOrigin?: { parentName?: unknown } } | undefined;
    if (typeof meta?.source === "string") return meta.source;
    const parent = meta?.xTeloOrigin?.parentName;
    current = typeof parent === "string" ? holderNamed(parent) : undefined;
  }
  return undefined;
}

/** The child application the loader followed for `source`, written in `file`. */
export function childApplicationOf(
  records: ApplicationSourceRecords,
  file: string | undefined,
  source: string,
): ChildApplication | undefined {
  const record = file ? records[file]?.[source] : undefined;
  return record && "application" in record ? record.application : undefined;
}

/** What a whole `!ref` supplied as a need is read against. */
export type NeedRefScope = Pick<ApplicationInputsScope, "resolveKind" | "needType">;

/**
 * A whole `!ref` supplied to a need of a child application, read against the
 * declaration it names: a referent that is no need or fulfilment of the child's
 * need type is `REFERENCE_KIND_MISMATCH`; a parent need stating less than the
 * child's, `NEED_FORWARD_INCOMPATIBLE`; a fulfilment's values held to the
 * child's parameters. `target` is the declaration the reference resolves to in
 * the scope it is written in, undefined where it names none.
 */
export function applicationNeedRefFindings(input: {
  readonly resource: ResourceManifest;
  readonly module: string | undefined;
  readonly source: string;
  readonly need: ChildApplicationNeed;
  readonly key: string;
  readonly path: string;
  readonly reference: { kind: string; name: string; alias?: string };
  readonly target: ResourceManifest | undefined;
  readonly scope: NeedRefScope;
}): { code: string; message: string; path: string }[] {
  const { resource, module, need, key, path, reference: value, target, scope } = input;
  const out: { code: string; message: string; path: string }[] = [];
  const report = (code: string, message: string) => out.push({ code, message, path });
  const lead = holderLead(resource);
  const declarer = `the application at '${input.source}'`;
  const shape = need.shape ?? (need.type?.startsWith("Telo.") ? scope.needType(need.type) : undefined);
  const written = value.alias ? `${value.alias}.${value.name}` : value.name;
  const supplied = suppliedBy(value, target, module, scope);
  if (!supplied || !need.type) return out;
  if (!supplied.type || !scope.needType(supplied.type)) {
    report(
      "REFERENCE_KIND_MISMATCH",
      `${lead}need '${key}' is need type ${quotedNeedType(need)}, and '${written}' is ` +
        `'${supplied.kind}', which is no need or fulfilment. A need is supplied by a need or ` +
        `fulfilment of its own type, or a map of its fields.`,
    );
    return out;
  }
  if (supplied.type !== need.type) {
    report(
      "REFERENCE_KIND_MISMATCH",
      `${lead}need '${key}' is need type ${quotedNeedType(need)}, and '${written}' is ` +
        `${quoteKind(supplied.type, undefined, supplied.kind)}. A need is supplied by a need or ` +
        `fulfilment of its own type.`,
    );
    return out;
  }
  if (supplied.fulfilment && shape) {
    for (const finding of fulfilmentValueFindings(
      supplied.fulfilment,
      shape,
      `${lead}need '${key}'`,
      need.type,
      path,
      need.parameters,
      written,
      quotedNeedType(need),
    )) {
      out.push({ code: finding.code, message: finding.message, path: finding.path });
    }
    return out;
  }
  // An optional referent is refused at every reference slot already
  // (`NEED_OPTIONAL_REFERENCED`), so only what a need states is compared.
  if (!supplied.need || supplied.need.optional) return out;
  for (const message of wholeForwardRefusals(lead, key, declarer, written, need, supplied.need, shape)) {
    report("NEED_FORWARD_INCOMPATIBLE", message);
  }
  return out;
}

/** What a message about `holder` opens with: an inline one by its kind alone. */
function holderLead(holder: ResourceManifest): string {
  return isGeneratedDeclaration(holder) && !isJudgedDeclaration(holder)
    ? `the inline ${printedKindOf(holder)}: `
    : messageLead(holder, holder.metadata?.name);
}

/** What a whole `!ref` names: a need of the holder's module (with what it
 *  states), a fulfilment it declares, or an instance an import exports. */
function suppliedBy(
  ref: { kind: string; name: string; alias?: string },
  target: ResourceManifest | undefined,
  module: string | undefined,
  scope: NeedRefScope,
): { kind: string; type?: string; need?: ForwardedNeed; fulfilment?: ResourceManifest } | undefined {
  if (ref.alias !== undefined && ref.alias !== "Self") {
    return { kind: ref.kind, type: scope.resolveKind(module, ref.kind) ?? ref.kind };
  }
  if (!target) return undefined;
  const kind = target.kind as string;
  const type = scope.resolveKind(module, kind);
  const injected = isInjectedDeclaration(target) ? injectedNeedOf(target) : undefined;
  if (injected) return { kind, ...(type ? { type } : {}), need: { ...injected, ...(type ? { type } : {}) } };
  return { kind, ...(type ? { type } : {}), fulfilment: target };
}

function reportFailure(
  record: Extract<ApplicationSourceRecord, { failure: unknown }>,
  lead: string,
  field: string,
  source: string,
  report: (code: string, message: string, path: string) => void,
): void {
  const code = importFailureCode(record.failure);
  const message =
    code === "INVALID_IMPORT_SOURCE"
      ? `${lead}'${field}: ${source}' is not a recognized application source. Expected ` +
        `'oci://host/repo@tag', 'https://…', or a relative path.`
      : code === "INVALID_IMPORT_TARGET"
        ? `${lead}cannot run '${source}': ${record.failure.message}`
        : `${lead}cannot resolve the application at '${source}': ${record.failure.message}`;
  report(code, message, field);
}

/** `inner` beneath the property chain `keys`, as a schema. */
function nestedSchema(keys: readonly string[], inner: Record<string, unknown>): Record<string, any> {
  return keys.reduceRight<Record<string, any>>(
    (schema, key) => ({ type: "object", properties: { [key]: schema } }),
    inner,
  );
}

/** `inner` beneath the property chain `keys`, as a value. */
function nestedValueOf(keys: readonly string[], inner: unknown): Record<string, unknown> {
  return keys.reduceRight<unknown>((value, key) => ({ [key]: value }), inner) as Record<string, unknown>;
}

/**
 * The schema an expression under a fed map is joined against — each map key
 * typed by the child's declaration of it — for a resource of an annotated kind
 * whose child the loader loaded; undefined otherwise. What the CEL slot-fit
 * check reads beside the kind's own schema, which types those maps as open.
 */
export function applicationInputsSlotSchema(
  resource: ResourceManifest,
  authorSchema: Record<string, any>,
  records: ApplicationSourceRecords,
  needType: (kind: string) => NeedTypeShape | undefined,
): Record<string, any> | undefined {
  const slot = readApplicationSourceSlot(authorSchema);
  if (!slot) return undefined;
  const source = (resource as Record<string, unknown>)[slot.field];
  const filePath = (resource.metadata as { source?: unknown } | undefined)?.source;
  if (typeof source !== "string" || typeof filePath !== "string") return undefined;
  const record = records[filePath]?.[source];
  if (!record || !("application" in record)) return undefined;
  const child = record.application;
  let schema: Record<string, any> = { type: "object", properties: {} };
  for (const block of APPLICATION_INPUT_BLOCKS) {
    const keys = slot.feeds[block];
    if (!keys) continue;
    const properties: Record<string, unknown> = {};
    if (block === "needs") {
      for (const need of child.needs) {
        const shape = need.shape ?? (need.type?.startsWith("Telo.") ? needType(need.type) : undefined);
        if (shape) properties[need.name] = { type: "object", properties: shape.fields };
      }
    } else if (block === "ports") {
      // Each value takes the brand and protocol of the child's port, so a
      // forwarded `ports.*` is held to what the child serves on it.
      for (const port of readApplicationPorts({ ports: child.ports })) {
        properties[port.name] = { ...PORT_SCHEMA, ...portValueSchema(port) };
      }
    } else {
      for (const [name, entry] of Object.entries(child[block])) properties[name] = inputValueSchema(entry);
    }
    schema = mergeNested(schema, keys, { type: "object", properties });
  }
  return liftFragmentDefs(schema);
}

/** `schema` with `inner` placed beneath the property chain `keys`. */
function mergeNested(
  schema: Record<string, any>,
  keys: readonly string[],
  inner: Record<string, unknown>,
): Record<string, any> {
  const [key, ...rest] = keys;
  const properties = { ...(schema.properties ?? {}) };
  properties[key!] =
    rest.length === 0 ? inner : mergeNested(properties[key!] ?? { type: "object", properties: {} }, rest, inner);
  return { ...schema, type: "object", properties };
}
