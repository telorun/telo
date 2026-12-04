/**
 * **The analyzer's own table of module functions** — what a rule condition's
 * module calls dispatch through when `telo check` runs the rule.
 *
 * A rule is evaluated by the analyzer, where no kernel binds anything, so it
 * dispatches through the engine's own per-evaluation namespace seam, from a
 * table of BODY evaluators instead of instances. A function written in CEL is evaluated whatever its determinism —
 * as the catalog's `now()` is — while one reaching a host-backed leaf fails when
 * called, as the catalog's host-backed stubs do. Both are refused where the
 * condition is written (`conditionCallRefusals`); the table only decides what
 * evaluating one anyway does.
 *
 * A body is evaluated as the kernel evaluates it: its arguments bound through the
 * one argument binding both halves share, its parameters and the functions its
 * own module can call in scope, and nothing else — charged to the calling
 * rule's cost meter, which the dispatch hands on. Each call reads the callee
 * class the reader selects, and a body's program is compiled once per class by
 * the shared function index.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { CelCostBudget, CelTimestamp } from "@telorun/cel";
import { loadTimeNow } from "./rule-condition.js";
import { buildCelEnvironment, type ModuleCallDispatch } from "@telorun/templating";
import { callArgumentBinding, type ShapeResolver } from "./callable-binding.js";
import { moduleNamesEnvironment, namespaceDispatchOf } from "./cel-environment.js";
import { renderChain, type CallableFlags } from "./callable-flags.js";
import type { CallableSignature } from "./callable-signature.js";
import type { FunctionResolution } from "./module-function-index.js";

/** A body, evaluated against its parameters and the table its own module's
 *  calls dispatch through. The table is an ARGUMENT rather than an activation
 *  entry: a namespaced call is dispatched through the engine's own per-
 *  evaluation seam, which no name in the activation can reach. */
export type BodyProgram = (
  activation: Record<string, unknown>,
  dispatch: ModuleCallDispatch,
  costBudget: CelCostBudget | undefined,
) => unknown;
type ModuleFunction = (
  args: readonly unknown[],
  now: CelTimestamp | undefined,
  costBudget: CelCostBudget | undefined,
) => unknown;

let evaluationEnv: ReturnType<typeof buildCelEnvironment> | undefined;

/** The program of a callable's body, read against its module's own names:
 *  a literal body is its own result; one that does not parse — which
 *  `CEL_SYNTAX_ERROR` reports where it is written — has none, so a rule
 *  calling it fails as a call to nothing runnable. */
export function compileBodyProgram(
  body: { readonly value: unknown; readonly source?: string } | undefined,
  moduleNames: ReadonlySet<string>,
): BodyProgram | undefined {
  if (!body) return undefined;
  if (body.source === undefined) {
    const literal = body.value;
    return () => literal;
  }
  evaluationEnv ??= buildCelEnvironment();
  const env = moduleNamesEnvironment(evaluationEnv, moduleNames);
  const parsed = env.parse(body.source);
  if (parsed.diagnostics.length > 0) return undefined;
  const program = env.compile(parsed);
  return (activation, dispatch, costBudget) =>
    program.evaluate(activation as never, {
      namespaceFunction: namespaceDispatchOf(dispatch),
      now: loadTimeNow(),
      ...(costBudget ? { costBudget } : {}),
    });
}

/** What the table reads: how a call resolves here, its signature, and its
 *  body's program, compiled once per class by the index. */
export interface EvaluatorSource {
  resolve(caller: ResourceManifest, qualified: string): FunctionResolution;
  signatureOf(manifest: ResourceManifest): CallableSignature;
  programOf(manifest: ResourceManifest): BodyProgram | undefined;
}

/** A dispatch table resolving each qualified name on first use, for one calling
 *  module. A real map: the CEL engine reads it as one. */
class ResolvingDispatch extends Map<string, ModuleFunction> {
  constructor(private readonly resolveEntry: (qualified: string) => ModuleFunction | undefined) {
    super();
  }

  override get(qualified: string): ModuleFunction | undefined {
    if (!super.has(qualified)) {
      const entry = this.resolveEntry(qualified);
      if (!entry) return undefined;
      super.set(qualified, entry);
    }
    return super.get(qualified);
  }

  override has(qualified: string): boolean {
    return this.get(qualified) !== undefined;
  }
}

export class FunctionBodyEvaluators {
  private readonly tables = new Map<ResourceManifest, ModuleCallDispatch>();

  constructor(
    private readonly functions: EvaluatorSource,
    private readonly flags: { ofCall(caller: ResourceManifest, qualified: string): CallableFlags | undefined },
    private readonly resolveRef: ShapeResolver,
  ) {}

  /** The functions an expression written in `caller`'s module may call. */
  dispatchFor(caller: ResourceManifest): ModuleCallDispatch {
    let table = this.tables.get(caller);
    if (!table) {
      table = new ResolvingDispatch((qualified) => this.entryFor(caller, qualified));
      this.tables.set(caller, table);
    }
    return table;
  }

  private entryFor(caller: ResourceManifest, qualified: string): ModuleFunction | undefined {
    const flags = this.flags.ofCall(caller, qualified);
    if (!flags) return undefined;
    if (flags.needsRuntimeHost) {
      // The catalog's own posture for a host-backed function: present, and
      // failing when called, since the analyzer has no host to run it on.
      return () => {
        throw new Error(
          `'${qualified}' needs the runtime's host (${renderChain(flags.needsRuntimeHostVia)}) and ` +
            "cannot run at telo check",
        );
      };
    }
    const resolution = this.functions.resolve(caller, qualified);
    if (resolution.status !== "resolved") return undefined;
    const target = resolution.manifest;
    const evaluate = this.functions.programOf(target);
    if (!evaluate) return undefined;
    const { params, returns } = this.functions.signatureOf(target);
    const binding = callArgumentBinding(qualified, params, returns, this.resolveRef);
    return (args, now, costBudget) => {
      const refused = binding.arityRefusal(args.length);
      if (refused) throw new Error(refused.message);
      return binding.result(evaluate(binding.bind(args), this.dispatchFor(target), costBudget));
    };
  }
}
