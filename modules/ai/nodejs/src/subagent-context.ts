import type { ResourceContext } from "@telorun/sdk";
import { InvokeError, jsonPointerSegment, valueIssue } from "@telorun/sdk";
import { selects } from "./agent-tools.js";
import {
  RUN_SUBAGENT,
  settingsOf,
  SUBAGENT_TYPES,
  type SubagentLimits,
  type SubagentsConfig,
  type SubagentTypes,
} from "./subagent-config.js";

/** What one subagent below those the agent lists reads of the agent's caller data. */
interface DeeperContext {
  path: string;
  /** Throws what `context` lacks. */
  validate(input: { context: Record<string, unknown> }): void;
}

/**
 * The agent's `context` held to what every subagent below the ones it lists reads.
 * The agent's own contract asks for what those down to the third level read where
 * its limits are written; this also holds the fourth and deeper, and every level
 * under a limit computed at run time. Only a subagent a run could start is asked —
 * `maxDepth` and `maxPerRun` reach its level, and every entry above it admits
 * `run_subagent` — so one that never starts demands nothing. Read from the
 * declarations once, at the agent's first call.
 */
export class SubagentContexts {
  private deeper?: DeeperContext[];

  constructor(
    private readonly config: SubagentsConfig | undefined,
    private readonly limits: SubagentLimits,
    private readonly ctx: ResourceContext,
    private readonly label: string,
  ) {}

  check(context: Record<string, unknown>): void {
    this.deeper ??= this.read();
    for (const { path, validate } of this.deeper) {
      try {
        validate({ context });
      } catch (error) {
        throw contextRefusal(`${this.label}: the caller's 'context' is not what the subagent '${path}' reads`, error);
      }
    }
  }

  private read(): DeeperContext[] {
    const found: DeeperContext[] = [];
    const reach = Math.min(this.limits.maxDepth, this.limits.maxPerRun);
    const walk = (types: SubagentTypes | undefined, path: string, pointer: string, depth: number) => {
      if (depth > reach) return;
      for (const [name, entry] of Object.entries(types ?? {})) {
        const at = `${path}.${name}`;
        const slot = `${pointer}/${jsonPointerSegment(name)}/subagent`;
        const settings = settingsOf(entry, at, this.label);
        if (depth > 1) found.push({ path: at, validate: this.validatorAt(slot) });
        // One whose own `tools` leave it out is refused when it is created.
        const delegates = entry.tools === undefined || selects(entry.tools, RUN_SUBAGENT);
        if (delegates) walk(settings.types, `${at}.subagent.types`, `${slot}/types`, depth + 1);
      }
    };
    walk(this.config?.types, SUBAGENT_TYPES, `/${SUBAGENT_TYPES.replace(".", "/")}`, 1);
    return found;
  }

  private validatorAt(slot: string): DeeperContext["validate"] {
    if (!this.ctx.resolveContract) {
      throw new Error(`${this.label}: this runtime cannot read the 'contextType' of a subagent below the ones it lists.`);
    }
    const { inputType } = this.ctx.resolveContract(slot);
    const validator = this.ctx.createSchemaValidator(inputType);
    return (input) => validator.validate(input);
  }
}

/** A finding of the runtime's validator. */
interface Finding {
  message: string;
  pointer?: string;
  keyword?: string;
}

/** `error` as an input contract refuses a value: what is wrong and where, never
 *  the value, which may hold what the caller keeps from the model. */
function contextRefusal(message: string, error: unknown): InvokeError {
  const findings = (error as { issues?: Finding[] }).issues ?? [];
  const reasons = findings.map((finding) => finding.message);
  return new InvokeError(
    "ERR_INPUT_INVALID",
    `${message}: ${reasons.length > 0 ? reasons.join("; ") : error instanceof Error ? error.message : String(error)}`,
    { issues: findings.map((finding) => valueIssue(finding.pointer ?? "", finding.keyword, { ...finding })) },
    { cause: error },
  );
}
