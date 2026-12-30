/**
 * The named shapes some configuration of an analysis varies, for a pass
 * reading declarations outside every key: no registry holds one, so each is
 * read as the class it takes where the reader stands.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { DefinitionRegistry, VaryingShapeClasses } from "./definition-registry.js";
import type { ShapeClass, ShapeInstance } from "./named-shape-reader.js";
import type { Condition } from "./presence-condition.js";
import type { NamedShapeLookup } from "./schema-reference.js";
import type { WorldReader } from "./world-reader.js";

export interface VaryingShapes {
  readonly classes: VaryingShapeClasses<Condition>;
  /** The class of `id` as `within` reads it — in the module instance it reads
   *  it through — where `read` decides its choices: undefined where it is not
   *  declared, null where several instances differ there and nothing `within`
   *  writes tells which it reads. */
  classAt(id: string, within: ResourceManifest, read: WorldReader<Condition>): ShapeClass | null | undefined;
  /** {@link classAt} in `instance`, undefined for one not known. */
  classIn(id: string, instance: ShapeInstance | undefined, read: WorldReader<Condition>): ShapeClass | null | undefined;
  /** Whether several instances of its module read `id`. */
  several(id: string): boolean;
  /** `body` run with `shapes` alone standing for the varying shapes, by id. */
  holding<T>(shapes: ReadonlyMap<string, Record<string, any>>, body: () => T): T;
}

/** Every named shape as `within` reads it where `read` decides its choices; a
 *  shape nothing tells the instance of is none. */
export function shapesReadIn(
  varying: VaryingShapes,
  defs: DefinitionRegistry,
  within: ResourceManifest,
  read: WorldReader<Condition>,
): NamedShapeLookup {
  return (id) => (varying.classes.classesOf(id) ? varying.classAt(id, within, read)?.schema : defs.shapeLookup(id));
}
