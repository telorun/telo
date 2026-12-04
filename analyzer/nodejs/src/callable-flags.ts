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
 * edit to the rule.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceManifest } from "@telorun/sdk";
import { auditCalls, buildCelEnvironment, type ModuleCallFlags } from "@telorun/templating";
import { moduleNamesEnvironment } from "./cel-environment.js";
import { moduleCallNamesOf } from "./module-call-names.js";
import type { ModuleFunctionIndex } from "./module-function-index.js";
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
    private readonly functions: ModuleFunctionIndex,
    private readonly moduleCallNames: ReadonlyMap<string, ReadonlySet<string>>,
  ) {}

  /** The flags of the function `qualified`, written in `caller`'s module,
   *  reaches — or undefined where it reaches no function. */
  ofCall(caller: ResourceManifest, qualified: string): CallableFlags | undefined {
    const resolution = this.functions.resolve(caller, qualified);
    if (resolution.status !== "resolved") return undefined;
    return this.withHead(this.derive(resolution.manifest), qualified);
  }

  /** The flags of a callable resource itself, its chain starting at `label`. */
  ofResource(manifest: ResourceManifest, label: string): CallableFlags {
    return this.withHead(this.derive(manifest), label);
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
    const source = body.source;
    if (source === undefined) {
      return { deterministic, needsRuntimeHost, nondeterministicTail, needsRuntimeHostTail };
    }

    parseEnv ??= buildCelEnvironment();
    // Read against the declaring module's own names: a call whose receiver is
    // one of them reaches another module's function, whose flags are derived
    // below rather than read off the catalog.
    const env = moduleNamesEnvironment(parseEnv, moduleCallNamesOf(this.moduleCallNames, manifest));
    const parsed = env.parse(source);
    if (parsed.diagnostics.length > 0) {
      // A body that does not parse is `CEL_SYNTAX_ERROR`'s to report, and calls
      // nothing anything could evaluate.
      return { deterministic, needsRuntimeHost, nondeterministicTail, needsRuntimeHostTail };
    }
    const calls = auditCalls(source, parsed.root, env, auditFlagsOf((qualified) => this.ofCall(manifest, qualified))).calls;
    for (const call of calls) {
      if (call.moduleCall) {
        // A call reaching no function is `FUNCTION_UNRESOLVED`'s to report; what
        // it would do is unknown, so it makes no promise either way.
        const flags = this.ofCall(manifest, call.name) ?? {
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
}
