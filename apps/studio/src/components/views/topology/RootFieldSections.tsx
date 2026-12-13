import { useRelays } from "../../../hooks/useRelays";
import type { ParsedResource, Selection } from "../../../model";
import { Chip, isSelected } from "./ModuleBarChip";
import { Section } from "./ModuleBarSection";
import type { RootFieldSection } from "./module-root-fields";

/**
 * The module root's properties that have no dedicated section, one each. A
 * section opens its property's form in the detail panel at `/<field>`, typed by
 * the schema the module kind declares for it.
 */
export function RootFieldSections({
  sections,
  root,
  moduleSchema,
  readOnly,
  selection,
  onSelect,
}: {
  sections: RootFieldSection[];
  root: ParsedResource;
  moduleSchema: Record<string, unknown> | undefined;
  readOnly: boolean;
  selection: Selection | null;
  onSelect: (selection: Selection) => void;
}) {
  const relay = useRelays();
  return (
    <>
      {sections.map((section) => {
        const open = relay(section.field, () =>
          onSelect({
            resource: { kind: root.kind, name: root.name },
            pointer: `/${section.field}`,
            schema: section.schema,
            document: moduleSchema,
          }),
        );
        return (
          <Section
            key={section.field}
            title={section.title}
            addTitle={`Set ${section.title}`}
            onAdd={readOnly || section.readOnly || section.isSet ? undefined : open}
          >
            <Chip
              chip={{ name: section.field, detail: section.summary }}
              active={isSelected(selection, root, `/${section.field}`)}
              openTitle={section.summary}
              onOpen={section.readOnly ? undefined : open}
            />
          </Section>
        );
      })}
    </>
  );
}
