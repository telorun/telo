import { builtinDocumentSchema } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { celEvalModeAtPointer, getCelEvalMode } from "./cel-utils";
import type { JsonSchemaProperty } from "./types";
import { offeredValueTags } from "./value-tag";

const application = builtinDocumentSchema("Application") as JsonSchemaProperty;

/** The tag ids the form offers at `pointer` of the module document. */
function tagsAt(pointer: string, field: JsonSchemaProperty): string[] {
  const mode = getCelEvalMode(field, celEvalModeAtPointer(application, pointer));
  return offeredValueTags(field, mode, false, false).map((tag) => tag.id);
}

describe("a form on a module root field", () => {
  it("offers no CEL tag on metadata.name and metadata.description", () => {
    const metadata = (application.properties as Record<string, JsonSchemaProperty>).metadata;
    const fields = metadata.properties as Record<string, JsonSchemaProperty>;
    expect(tagsAt("/metadata/name", fields.name)).not.toContain("cel");
    expect(tagsAt("/metadata/description", fields.description)).not.toContain("cel");
    expect(tagsAt("/metadata/description", fields.description)).not.toContain("interpolate");
  });

  it("still offers CEL on a field the schema declares CEL-bearing", () => {
    const timeZone = (application.properties as Record<string, JsonSchemaProperty>).timeZone;
    expect(celEvalModeAtPointer(application, "/timeZone")).toBe("compile");
    expect(tagsAt("/timeZone", timeZone)).toContain("cel");
  });
});
