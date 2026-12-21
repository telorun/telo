/**
 * A target a declaration judgement judges a slot against when the target is
 * known only by kind and contract (`ctx.prepareDeclaration`'s `standIns`): a
 * synthesized declaration of the kind, holding the contract as its own
 * `inputType` / `outputType`, beside the judged one.
 *
 * It is an injected declaration (`resource-input.ts`) — supplied from outside,
 * never validated as an instance, read kind-only by rules and CEL — that, unlike
 * a resource input, is authoritative about its contract: a reader skipping an
 * injected target because the instance behind it may narrow the kind's
 * contract reads a stand-in's. Never created or dispatched.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { DeclarationPlacement } from "./declaration-judgement.js";
import type { TargetContract } from "./prepared-document.js";
import { INJECTED } from "./resource-input.js";

/** Marker stamped beside the injected one on a target stand-in. Read through
 *  {@link isTargetStandIn}. */
const TARGET_STAND_IN = "xTeloTargetStandIn";

/** The source a stand-in is filed under: it was read from no file, and a
 *  finding at it is no finding about the judged document. */
const TARGET_STAND_IN_SOURCE = "telo-target-stand-in:";

/** Whether `manifest` is a target stand-in. */
export function isTargetStandIn(manifest: unknown): boolean {
  const metadata = (manifest as { metadata?: Record<string, unknown> } | undefined)?.metadata;
  return metadata?.[TARGET_STAND_IN] === true;
}

/** The stand-in of `contract`, named `name`, declared where `placement` says. */
export function targetStandInDeclaration(contract: TargetContract, name: string, placement: DeclarationPlacement): ResourceManifest {
  return {
    kind: contract.kind,
    metadata: {
      name,
      module: placement.module,
      ...(placement.importPath ? { importPath: [...placement.importPath] } : {}),
      source: TARGET_STAND_IN_SOURCE,
      sourceLine: 0,
      [INJECTED]: true,
      [TARGET_STAND_IN]: true,
    },
    ...(contract.inputType !== undefined ? { inputType: structuredClone(contract.inputType) } : {}),
    ...(contract.outputType !== undefined ? { outputType: structuredClone(contract.outputType) } : {}),
  } as unknown as ResourceManifest;
}
