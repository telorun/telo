import { canonicalTypeSchemaId, RuntimeError } from "@telorun/sdk";
import type { RootSchemas } from "./element.js";
import type { ShapeReader } from "./model-schema.js";
import { isChain, type PathBinding } from "./row-binding.js";
import { shapeAt } from "./value-node.js";

/**
 * Refuses a binding that is no chain to a command a root in scope offers (a
 * `Ui.Command` member of it): the runtime twin of the type the analyzer gives
 * each root a region binds.
 */
export function commandAt(binding: PathBinding, roots: RootSchemas, reader: ShapeReader, where: string): void {
  const id = canonicalTypeSchemaId("Ui", "Command");
  const command = reader.ctx.lookupSchema(id);
  const target = shapeAt(isChain(binding) ? binding : undefined, roots, reader, where);
  if (target?.some(({ root }) => root === command || root.$id === id) === true) return;
  const written = isChain(binding) ? `'${[binding.root, ...binding.path].join(".")}'` : "a fixed value";
  throw new RuntimeError(
    "ERR_UI_COMMAND_UNRESOLVED",
    `${where}: the element names ${written}, which is no command a root in scope offers. Name a command of a root the place binds, such as 'chat.exportTranscript' in a chat's header.`,
  );
}
