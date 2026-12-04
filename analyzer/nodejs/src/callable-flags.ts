/**
 * **Whether a function is deterministic, and whether it needs its host** —
 * derived for a function written in CEL, claimed by a native one.
 *
 * A body's two flags follow from everything it calls: a catalog function carries
 * its own (`now()` is non-deterministic, `sha256()` needs the running host — a
 * host-backed function the dialect does not supply everywhere), and a module
 * function carries what this derivation says about it, recursively. A native
 * callable always needs the running host — the analyzer never has its code — and is
 * deterministic only where the kind supplying its controller claims
 * `deterministic: true`. Derived rather than declared, so a body's flags can
 * never be written wrong.
 *
 * Every answer carries the CHAIN to the leaf that decided it (`Billing.isStale →
 * now()`), because a flag is only actionable when the author can see which call
 * made it. Recomputed per analysis rather than cached per expression: a rule
 * calling a body must see `now()` the moment it is added to the body, with no
 * edit to the rule. Where the shared function index decides the two flags (a
 * condition per class, `decisionOf`), this derivation only phrases the chain,
 * when a message reads it.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceManifest } from "@telorun/sdk";
import { auditCalls, buildCelEnvironment, type ModuleCallFlags } from "@telorun/templating";
import { moduleNamesEnvironment } from "./cel-environment.js";
import { moduleCallNamesOf } from "./module-call-names.js";
import type { FunctionResolution } from "./module-function-index.js";
import { catalogCallNeedsRuntimeHost } from "./runtime-host-supply.js";

export interface CallableFlags {
  readonly deterministic: boolean;
  readonly needsRuntimeHost: boolean;
  /** The calls from the function to the leaf that makes it non-deterministic,
   *  as written — empty when it is deterministic. */
  readonly nondeterministicVia: readonly string[];
  /** The calls from the function to the leaf that needs the host — empty when
   *  it does not. */
  readonly needsRuntimeHostVia: readonly string[];
}

/** One call a body makes, as the call audit lists it. */
export interface BodyCall {
  readonly name: string;
  readonly moduleCall?: true;
  readonly deterministic?: boolean;
  readonly hostBacked?: boolean;
}

/** What flags are read off: how a call resolves, a callable's body and claim,
 *  and — where the index decides them — the decision part. */
export interface FlagSource {
  resolve(caller: ResourceManifest, qualified: string): FunctionResolution | { readonly status: string; readonly manifest?: ResourceManifest };
  bodyOf(manifest: ResourceManifest): { readonly value: unknown; readonly source?: string } | undefined;
  claimsDeterministic(manifest: ResourceManifest): boolean;
  /** The calls a body makes, parsed once by the index; parsed here where absent. */
  bodyCallsOf?(manifest: ResourceManifest): readonly BodyCall[] | undefined;
  /** Whether a callable is deterministic and needs the running host, decided
   *  by the index; derived here, with the chain, where absent. */
  decisionOf?(manifest: ResourceManifest): { readonly deterministic: boolean; readonly needsRuntimeHost: boolean };
}

interface Derived {
  readonly deterministic: boolean;
  readonly needsRuntimeHost: boolean;
  /** The chain BELOW the function itself. */
  readonly nondeterministicTail: readonly string[];
  readonly needsRuntimeHostTail: readonly string[];
}

/** A function the analyzer is still deriving: a call reaching it again is a
 *  cycle, which `DEPENDENCY_CYCLE` reports, and contributes nothing here — the
 *  function being derived accounts for its own calls. */
const IN_PROGRESS: Derived = {
  deterministic: true,
  needsRuntimeHost: false,
  nondeterministicTail: [],
  needsRuntimeHostTail: [],
};

let parseEnv: ReturnType<typeof buildCelEnvironment> | undefined;

/** Function flags as templating's call audit reads a module call's: its
 *  `hostBacked` is whether the callee needs the running host. */
export function auditFlagsOf(flagsOf: (qualified: string) => CallableFlags | undefined): ModuleCallFlags {
  return (qualified) => {
    const flags = flagsOf(qualified);
    return flags && { deterministic: flags.deterministic, hostBacked: flags.needsRuntimeHost };
  };
}

/** A chain rendered for a message. */
export function renderChain(via: readonly string[]): string {
  return via.join(" → ");
}

export class CallableFlagsIndex {
  private readonly derived = new Map<ResourceManifest, Derived>();
  /** The functions being derived, outermost first. */
  private readonly inProgress: ResourceManifest[] = [];
  /** Per derivation depth, the shallowest in-progress function it has read. A
   *  result that read one shallower than itself lacks that function's own calls,
   *  so it is not cached: whichever function is asked about first in a cycle
   *  gets a complete answer, and so does every other one asked about later. */
  private readonly readInProgressAt: number[] = [];

  constructor(
    private readonly functions: FlagSource,
    private readonly moduleCallNames: ReadonlyMap<string, ReadonlySet<string>>,
  ) {}

  /** The flags of the function `qualified`, written in `caller`'s module,
   *  reaches — or undefined where it reaches no function. */
  ofCall(caller: ResourceManifest, qualified: string): CallableFlags | undefined {
    const resolution = this.functions.resolve(caller, qualified);
    if (resolution.status !== "resolved") return undefined;
    return this.flagsOf(resolution.manifest!, qualified);
  }

  /** The flags of a callable resource itself, its chain starting at `label`. */
  ofResource(manifest: ResourceManifest, label: string): CallableFlags {
    return this.flagsOf(manifest, label);
  }

  /** The flags of a call as this derivation reads them: a cycle back to a
   *  function still being derived contributes nothing. */
  private derivedCall(caller: ResourceManifest, qualified: string): CallableFlags | undefined {
    const resolution = this.functions.resolve(caller, qualified);
    if (resolution.status !== "resolved") return undefined;
    return this.withHead(this.derive(resolution.manifest!), qualified);
  }

  /** The decision where the index makes it; the chain, a text read only when a
   *  message is phrased, by the derivation below. */
  private flagsOf(manifest: ResourceManifest, head: string): CallableFlags {
    const decided = this.functions.decisionOf?.(manifest);
    if (!decided) return this.withHead(this.derive(manifest), head);
    let chains: CallableFlags | undefined;
    const chain = () => (chains ??= this.withHead(this.derive(manifest), head));
    return {
      deterministic: decided.deterministic,
      needsRuntimeHost: decided.needsRuntimeHost,
      get nondeterministicVia() {
        return decided.deterministic ? [] : chain().nondeterministicVia;
      },
      get needsRuntimeHostVia() {
        return decided.needsRuntimeHost ? chain().needsRuntimeHostVia : [];
      },
    };
  }

  private withHead(derived: Derived, head: string): CallableFlags {
    return {
      deterministic: derived.deterministic,
      needsRuntimeHost: derived.needsRuntimeHost,
      nondeterministicVia: derived.deterministic ? [] : [head, ...derived.nondeterministicTail],
      needsRuntimeHostVia: derived.needsRuntimeHost ? [head, ...derived.needsRuntimeHostTail] : [],
    };
  }

  private derive(manifest: ResourceManifest): Derived {
    const known = this.derived.get(manifest);
    if (known) return known;
    const cycleAt = this.inProgress.indexOf(manifest);
    if (cycleAt !== -1) {
      const reader = this.inProgress.length - 1;
      this.readInProgressAt[reader] = Math.min(this.readInProgressAt[reader]!, cycleAt);
      return IN_PROGRESS;
    }
    const depth = this.inProgress.length;
    this.inProgress.push(manifest);
    this.readInProgressAt[depth] = Infinity;
    try {
      const result = this.deriveUncached(manifest);
      const readAt = this.readInProgressAt[depth]!;
      // Read a function still being derived above this one: the result lacks
      // that function's own calls, so it answers for this derivation only.
      if (readAt >= depth) this.derived.set(manifest, result);
      else if (depth > 0) {
        this.readInProgressAt[depth - 1] = Math.min(this.readInProgressAt[depth - 1]!, readAt);
      }
      return result;
    } finally {
      this.inProgress.pop();
      this.readInProgressAt.length = depth;
    }
  }

  private deriveUncached(manifest: ResourceManifest): Derived {
    const body = this.functions.bodyOf(manifest);
    if (!body) {
      return {
        deterministic: this.functions.claimsDeterministic(manifest),
        needsRuntimeHost: true,
        nondeterministicTail: [],
        needsRuntimeHostTail: [],
      };
    }

    let deterministic = true;
    let needsRuntimeHost = false;
    let nondeterministicTail: readonly string[] = [];
    let needsRuntimeHostTail: readonly string[] = [];
    const calls = this.functions.bodyCallsOf?.(manifest) ?? this.parsedCalls(body.source, manifest);
    for (const call of calls) {
      if (call.moduleCall) {
        // A call reaching no function is `FUNCTION_UNRESOLVED`'s to report; what
        // it would do is unknown, so it makes no promise either way.
        const flags = this.derivedCall(manifest, call.name) ?? {
          deterministic: false,
          needsRuntimeHost: true,
          nondeterministicVia: [call.name],
          needsRuntimeHostVia: [call.name],
        };
        if (deterministic && !flags.deterministic) {
          deterministic = false;
          nondeterministicTail = flags.nondeterministicVia;
        }
        if (!needsRuntimeHost && flags.needsRuntimeHost) {
          needsRuntimeHost = true;
          needsRuntimeHostTail = flags.needsRuntimeHostVia;
        }
        continue;
      }
      if (deterministic && call.deterministic === false) {
        deterministic = false;
        nondeterministicTail = [`${call.name}()`];
      }
      if (!needsRuntimeHost && call.hostBacked === true && catalogCallNeedsRuntimeHost(call.name)) {
        needsRuntimeHost = true;
        needsRuntimeHostTail = [`${call.name}()`];
      }
    }
    return { deterministic, needsRuntimeHost, nondeterministicTail, needsRuntimeHostTail };
  }

  private parsedCalls(source: string | undefined, manifest: ResourceManifest): readonly BodyCall[] {
    if (source === undefined) return [];
    parseEnv ??= buildCelEnvironment();
    // Read against the declaring module's own names: a call whose receiver is
    // one of them reaches another module's function, whose flags are derived
    // here rather than read off the catalog.
    const env = moduleNamesEnvironment(parseEnv, moduleCallNamesOf(this.moduleCallNames, manifest));
    const parsed = env.parse(source);
    // A body that does not parse is `CEL_SYNTAX_ERROR`'s to report, and calls
    // nothing anything could evaluate.
    if (parsed.diagnostics.length > 0) return [];
    return auditCalls(source, parsed.root, env).calls;
  }
}
