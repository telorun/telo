import type { JsonSchema, KindSchemaResult, ViewModel } from "@telorun/editor-protocol";

/** The slice of a language session the store reads. */
export interface KindSchemaSource {
  supportsKindSchema(modulePath: string): boolean | undefined;
  kindSchema(modulePath: string, kind: string): Promise<KindSchemaResult>;
}

/** A kind as the module's engine reads it. `schema` is absent until the
 *  engine's answer for the kind's digest arrives; `newDeclaration` is what a
 *  new declaration of the kind is written with, absent when the engine gives
 *  none. */
export interface EngineKind {
  /** The kind's own name, without its module. */
  name: string;
  capability: string;
  schema?: JsonSchema;
  newDeclaration?: Record<string, unknown>;
  /** A kind of the built-in vocabulary a module may declare. */
  builtin?: true;
}

/** An engine's answer for one digest. */
interface HeldKind {
  schema: JsonSchema;
  newDeclaration?: Record<string, unknown>;
}

/** What the engine says of the kinds of one module, by canonical kind; a kind
 *  its model does not list is absent. */
export type EngineKinds = ReadonlyMap<string, EngineKind>;

/**
 * The kind schemas the workspace's engines serve, held by digest: a view model
 * names each kind's digest, and only a digest not held yet is asked for, so an
 * edit that leaves a kind's schema alone asks nothing.
 */
export class KindSchemaStore {
  private readonly held = new Map<string, HeldKind>();
  /** Digests asked for and not answered, or whose answer failed. */
  private readonly asked = new Set<string>();
  /** The digests each module's latest model names. */
  private readonly named = new Map<string, Set<string>>();
  private readonly listeners = new Set<() => void>();
  private revision = 0;

  constructor(
    private readonly source: KindSchemaSource,
    /** Told why a schema could not be read; the kind keeps Studio's own reading. */
    private readonly onFailure: (message: string) => void,
  ) {}

  /** Whether the engine serving the module serves kind schemas. */
  serves(modulePath: string): boolean {
    return this.source.supportsKindSchema(modulePath) === true;
  }

  /** Asks the module's engine for every digest of `model` not held yet. */
  request(modulePath: string, model: ViewModel): void {
    this.forget(modulePath, model);
    for (const kind of model.moduleGraph?.kinds ?? []) {
      const digest = kind.schemaDigest;
      if (!digest || this.held.has(digest) || this.asked.has(digest)) continue;
      this.asked.add(digest);
      this.source.kindSchema(modulePath, kind.id).then(
        (answer) => {
          if (!answer) {
            // The engine dropped the module meanwhile; its next model asks again.
            this.asked.delete(digest);
            return;
          }
          // Held under the digest it was computed for, which a later analysis
          // may have moved past the one asked for.
          this.asked.delete(digest);
          this.held.set(answer.digest, {
            schema: answer.schema,
            ...(answer.newDeclaration ? { newDeclaration: answer.newDeclaration } : {}),
          });
          this.changed();
        },
        (error: unknown) =>
          this.onFailure(
            `Couldn't read the schema of ${kind.id}: ${error instanceof Error ? error.message : String(error)}`,
          ),
      );
    }
  }

  /** Drops every held schema no module's latest model names any more — an edit
   *  to a definition moves its digests on — keeping one still being fetched. */
  private forget(modulePath: string, model: ViewModel): void {
    this.named.set(
      modulePath,
      new Set((model.moduleGraph?.kinds ?? []).flatMap((kind) => (kind.schemaDigest ? [kind.schemaDigest] : []))),
    );
    const current = new Set([...this.named.values()].flatMap((digests) => [...digests]));
    for (const digest of this.held.keys()) {
      if (!current.has(digest) && !this.asked.has(digest)) this.held.delete(digest);
    }
  }

  /** The engine's reading of `model`'s kinds, schemas as far as they are held. */
  kindsOf(model: ViewModel): EngineKinds {
    const out = new Map<string, EngineKind>();
    for (const kind of model.moduleGraph?.kinds ?? []) {
      const held = kind.schemaDigest ? this.held.get(kind.schemaDigest) : undefined;
      out.set(kind.id, {
        name: kind.name,
        capability: kind.capability ?? "",
        ...(kind.builtin ? { builtin: true as const } : {}),
        ...held,
      });
    }
    return out;
  }

  /** Text equal for two models exactly when {@link kindsOf} reads them alike. */
  signatureOf(model: ViewModel): string {
    return (model.moduleGraph?.kinds ?? [])
      .map((kind) => {
        const held = kind.schemaDigest && this.held.has(kind.schemaDigest) ? kind.schemaDigest : "";
        return `${kind.id}\u0000${kind.capability ?? ""}\u0000${held}`;
      })
      .join("\u0001");
  }

  /** Increases whenever a schema arrives. */
  get version(): number {
    return this.revision;
  }

  subscribe(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => void this.listeners.delete(listener) };
  }

  private changed(): void {
    this.revision++;
    for (const listener of [...this.listeners]) listener();
  }
}
