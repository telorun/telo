/**
 * How an `if` decides a value, for the one default rule (`schema-defaults.ts`):
 * judged as the validator judges it — a validation that fills nothing — with
 * every value not known yet a stand-in committing to nothing (it satisfies no
 * type, constant or format), and its findings held to the stand-in judge
 * (`schema-findings-judge.ts`) as a union branch's are. `if` passing with no
 * finding — whatever the stand-ins hold — fills `then`; failing with a finding
 * no stand-in excuses fills `else`; anything else is undecided, and `held` when
 * the caller answers that some stand-in it rests on is a value known once the
 * resource is created.
 *
 * Browser-safe; each half hands it the no-default node validator that holds the
 * kind's named shapes.
 */
import { isCelRecord, opaqueSchemaView } from "@telorun/sdk";
import type { SchemaIfVerdict, SchemaPart } from "./schema-defaults.js";
import { judgeSchemaFindings } from "./schema-findings-judge.js";
import { SchemaNodeValidator } from "./schema-node-validator.js";
import type { NamedShapeLookup } from "./schema-reference.js";
import { createAjv } from "./schema-validation.js";
import { readStandIn, type StandIns } from "./stand-in-findings.js";

type Key = string | number;

export interface SchemaIfJudgementOptions {
  /** A value the caller's domain holds that is not known yet, beside an expression. */
  readonly unknown?: (value: unknown) => boolean;
  /** Whether the stand-in for `value`, at `keys` of the instance, is known
   *  once the resource is created. Absent: none is. */
  readonly knownAtCreation?: (keys: readonly Key[], value: unknown) => boolean;
}

const shapeValidators = new WeakMap<NamedShapeLookup, SchemaNodeValidator>();

/** The node validator applying no default that holds the named shapes `shapes`
 *  answers — one per lookup, so a node compiles once. */
export function shapeNodeValidator(shapes: NamedShapeLookup): SchemaNodeValidator {
  let nodes = shapeValidators.get(shapes);
  if (!nodes) {
    nodes = new SchemaNodeValidator(createAjv("analysis-verbose"), {
      resolveReference: (id) => shapes(id),
      run: (check, value) => check(opaqueSchemaView(value)),
    });
    shapeValidators.set(shapes, nodes);
  }
  return nodes;
}

/** The `decide` seam of `schemaDefaults` over `nodes`, a validator applying no default. */
export function schemaIfJudgement(
  nodes: SchemaNodeValidator,
  options: SchemaIfJudgementOptions = {},
): (part: SchemaPart, value: unknown, keys: readonly Key[]) => SchemaIfVerdict {
  const { unknown, knownAtCreation } = options;
  return (part, value, keys) => {
    const standIns: StandIns = new Map();
    const data = standingIn(value, "", standIns, unknown);
    const viewed = opaqueSchemaView(data);
    const raised = nodes.findingsWithin(part.root, part.schema, viewed);
    if (raised === undefined || !Array.isArray(raised)) return undecided();
    if (raised.length === 0) return true;
    if (standIns.size === 0) return false;
    const judged = judgeSchemaFindings(raised, {
      value: data,
      schema: part.schema,
      standIns,
      validate: (node, v) => nodes.findingsWithin(part.root, node, opaqueSchemaView(v)),
      reference: (node, ref) => nodes.reference(node, ref),
    });
    if (!judged.finished) return undecided();
    if (judged.issues.length > 0) return false;
    return undecided();

    function undecided(): SchemaIfVerdict {
      if (!knownAtCreation) return undefined;
      for (const pointer of standIns.keys()) {
        const at = pointer === "" ? [] : pointer.slice(1).split("/").map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
        if (knownAtCreation([...keys, ...at.map((s, i) => (Array.isArray(valueAt(value, at.slice(0, i))) ? Number(s) : s))], valueAt(value, at))) {
          return "held";
        }
      }
      return undefined;
    }
  };
}

function valueAt(root: unknown, keys: readonly string[]): unknown {
  let node = root;
  for (const key of keys) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** `value` with every value not known yet replaced by a stand-in of its own —
 *  a symbol, which no keyword but presence accepts — recorded in `standIns`. */
function standingIn(value: unknown, pointer: string, standIns: StandIns, unknown?: (value: unknown) => boolean): unknown {
  const reading = unknown?.(value) ? undefined : readStandIn(value);
  if (reading?.kind === "value") return reading.value;
  if (reading || unknown?.(value)) {
    standIns.set(pointer, { class: "computed" });
    return Symbol("not known yet");
  }
  if (Array.isArray(value)) return value.map((item, i) => standingIn(item, `${pointer}/${i}`, standIns, unknown));
  if (!isCelRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(value)) {
    out[key] = standingIn(member, `${pointer}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`, standIns, unknown);
  }
  return out;
}
