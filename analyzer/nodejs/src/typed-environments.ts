/**
 * The typed CEL environments of one analysis, keyed by what each is built
 * from: the reader's typing (a parameter scope, an import's inputs, or the
 * kernel globals), the declaring module's blocks, the context schema in force
 * and the module namespaces with their callables. Two sites — in two keys or
 * one — whose inputs have equal content share one environment, so a build
 * happens once per distinct content.
 *
 * Browser-safe.
 */
import type { CelEnvironment } from "@telorun/cel";
import { reportKeyCost } from "./cel-site-judgements.js";
import { ContentKeys } from "./content-keys.js";

export class TypedEnvironments {
  private readonly built = new Map<string, CelEnvironment>();
  /** The key of every input: shared nodes (a registry's schema, a module's
   *  globals) are keyed once, by identity. */
  private readonly keys = new ContentKeys();

  /** Key `value` by its identity from now on — never by its content: a
   *  module's shared globals base, one object per declaring module for the
   *  whole analysis. */
  identify(value: object): void {
    this.keys.identify(value);
  }

  identifies(value: unknown): boolean {
    return this.keys.identifies(value);
  }

  /** Every environment built so far. */
  environments(): Iterable<CelEnvironment> {
    return this.built.values();
  }

  /** The environment built from `inputs`, building it on first request. */
  environmentFor(inputs: unknown, build: () => CelEnvironment): CelEnvironment {
    const content = this.keys.keyOf(inputs);
    const known = this.built.get(content);
    if (known) return known;
    const env = build();
    this.built.set(content, env);
    reportKeyCost({ kind: "typed-environment", content });
    return env;
  }
}
