import { isTextRecord, type ResourceContext } from "@telorun/sdk";
import { isPublished, loadPublished, readDeclaration, type Declared } from "@telorun/visualization";

/** The chart or mark held at the JSON Pointer `at` of the resource, each published function in it the function itself and each outlines read. */
export function readDrawable(value: unknown, at: string, ctx: ResourceContext, owner: string): Promise<Declared> {
  return loaded(readDeclaration(value, at, ctx, owner), owner) as Promise<Declared>;
}

async function loaded(part: unknown, owner: string): Promise<unknown> {
  if (Array.isArray(part)) return Promise.all(part.map((item) => loaded(item, owner)));
  if (typeof part !== "object" || part === null || isTextRecord(part)) return part;
  let defaults: Readonly<Record<string, unknown>> | undefined;
  const members = Object.entries(part).map(async ([name, member]) => {
    if (name === "props") return [name, member];
    if (!isPublished(member)) return [name, await loaded(member, owner)];
    const drawing = await loadPublished(member, owner);
    defaults ??= drawing.defaults;
    return [name, drawing.value];
  });
  const read = Object.fromEntries(await Promise.all(members));
  return defaults === undefined ? read : { ...read, props: { ...defaults, ...read.props } };
}
