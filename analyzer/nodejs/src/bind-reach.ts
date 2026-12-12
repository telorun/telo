/**
 * What reaches a root `ports:` entry from a set of declarations: every bind
 * endpoint a resource holds or forwards (`bind-endpoints.ts`), every input of an
 * import its `metadata.listenPortInputs` stamp lists (the value the import supplies
 * for it, and the address the library's endpoint reads through it), and every entry
 * of a `ports:` map a resource feeds a child application through
 * `x-telo-application-source`. Each item is read once per option on the way to it
 * and held where its source and those options are; over one configuration nothing
 * chooses ({@link AS_WRITTEN}). The bind checks, the listener check and the
 * kernel's `undeclaredListenerPortsIn` read this one reach.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import {
  heldValuesAt,
  type BindReader,
  type HeldBindEndpoint,
  type ValueReading,
  type WrittenAddress,
} from "./bind-endpoints.js";
import { isKindDocument } from "./kind-declaration.js";
import { suppliedAddress, type ListenPortInput } from "./listen-port-inputs.js";
import { isModuleKind } from "./module-kinds.js";

/** A declaration the reach reads: a resource or a `Telo.Import`, its kind spelled
 *  in the module `writtenIn` stamps, held where `holding` is. */
export interface BindSource<H, S> {
  /** What the source's items name it by. */
  readonly source: S;
  /** The declaration as the reading holds it. */
  readonly value: unknown;
  readonly kind: string;
  readonly writtenIn: unknown;
  /** The stamp of an import: the library inputs reaching an endpoint. */
  readonly stamped?: readonly ListenPortInput[];
  readonly holding: H;
}

/** One thing reaching a port, with where it holds. */
export type BindReachItem<H, S> =
  | { readonly reach: "endpoint"; readonly source: S; readonly endpoint: HeldBindEndpoint<H>; readonly port: unknown; readonly holding: H }
  | {
      readonly reach: "input";
      readonly source: S;
      readonly input: ListenPortInput;
      /** The value the import supplies for the input. */
      readonly port: unknown;
      /** The library endpoint's address as this import supplies it. */
      readonly address: WrittenAddress;
      readonly holding: H;
    }
  | { readonly reach: "fed"; readonly source: S; readonly port: unknown; readonly holding: H };

/** The import stamp `metadata` carries, or none. */
export function listenPortStamp(metadata: unknown): readonly ListenPortInput[] {
  const stamped = (metadata as { listenPortInputs?: unknown } | undefined)?.listenPortInputs;
  return Array.isArray(stamped) ? (stamped as ListenPortInput[]) : [];
}

/** Everything `sources` reach a port with, each item once per option on the way. */
export function bindReachOf<H, S>(
  reader: BindReader,
  sources: Iterable<BindSource<H, S>>,
  reading: ValueReading<H>,
): BindReachItem<H, S>[] {
  const out: BindReachItem<H, S>[] = [];
  for (const each of sources) {
    const { source, value, kind, writtenIn, holding } = each;
    if (kind === "Telo.Import") {
      for (const input of each.stamped ?? []) {
        for (const port of heldValuesAt(value, ["variables", input.input], holding, reading)) {
          const addresses =
            "input" in input.address
              ? heldValuesAt(value, ["variables", input.address.input], port.holding, reading).map((supplied) => ({
                  address: suppliedAddress(supplied.value, (input.address as { default?: string }).default),
                  holding: supplied.holding,
                }))
              : [{ address: input.address, holding: port.holding }];
          for (const { address, holding: held } of addresses) {
            out.push({ reach: "input", source, input, port: port.value, address, holding: held });
          }
        }
      }
      continue;
    }
    for (const endpoint of reader.heldEndpointsOf(value, kind, writtenIn, holding, reading)) {
      out.push({ reach: "endpoint", source, endpoint, port: endpoint.port, holding: endpoint.holding });
    }
    for (const fed of reader.heldFedPortsOf(value, kind, writtenIn, holding, reading)) {
      out.push({ reach: "fed", source, port: fed.value, holding: fed.holding });
    }
  }
  return out;
}

/**
 * The sources of one configuration's declarations of the entry's own modules —
 * `analysisOnly` names the ones a run of the same manifest does not hold (a
 * template body's forward views), which reach nothing — and, `withMembers`, every
 * scope member each holds, its kind spelled in its holder's module.
 */
export function plainBindSources(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
  reader: BindReader,
  analysisOnly: (manifest: ResourceManifest) => boolean,
  withMembers: boolean,
): BindSource<undefined, ResourceManifest>[] {
  const out: BindSource<undefined, ResourceManifest>[] = [];
  const add = (manifest: ResourceManifest, writtenIn: unknown): void => {
    if (typeof manifest.kind !== "string" || isModuleKind(manifest.kind) || isKindDocument(manifest)) return;
    out.push({
      source: manifest,
      value: manifest,
      kind: manifest.kind,
      writtenIn,
      ...(manifest.kind === "Telo.Import" ? { stamped: listenPortStamp(manifest.metadata) } : {}),
      holding: undefined,
    });
  };
  for (const manifest of manifests) {
    const module = (manifest.metadata as { module?: unknown } | undefined)?.module;
    if (typeof module !== "string" || !rootModules.has(module) || analysisOnly(manifest)) continue;
    add(manifest, manifest.metadata);
    if (withMembers && manifest.kind !== "Telo.Import") {
      for (const member of reader.membersOf(manifest)) add(member.declaration, member.writtenIn);
    }
  }
  return out;
}
