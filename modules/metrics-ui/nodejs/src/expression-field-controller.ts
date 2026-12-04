export const METRICS_UI_EXPRESSION_PROPERTY_INVALID = "METRICS_UI_EXPRESSION_PROPERTY_INVALID";

/** The canonical identity of the metrics expression shape, as a form's declared model names it. */
const EXPRESSION = "telo:Metrics/Expression";

interface ModelProperty {
  $ref?: unknown;
  title?: unknown;
  description?: unknown;
}

interface FieldResource {
  property: string;
  basePath: string;
  group?: string | null;
  visible?: unknown;
}

/** A text as a renderer receives it: the words of no language in particular, looked up as written. */
const record = (words: string) => ({ text: words.replace(/[\\{}]/g, (c) => `\\${c}`), context: null, lang: "und", computed: false });

/** An app-relative address as a renderer receives it. */
const address = (path: string) => ({ path: { value: path }, pathParams: {}, queryParams: {} });

/** Answers a parsed-text field over a property holding a metrics expression,
 *  read and written as PromQL by the `MetricsUi.Api` at `basePath`, or why the
 *  property cannot hold one. */
export async function create(resource: FieldResource) {
  return {
    async invoke({ model }: { model: { properties?: Record<string, ModelProperty> } }) {
      const property = model.properties?.[resource.property];
      if (!property) return { property: resource.property, problems: [] };
      if (property.$ref !== EXPRESSION) {
        return {
          property: resource.property,
          problems: [
            {
              code: METRICS_UI_EXPRESSION_PROPERTY_INVALID,
              message: `enters a property that is not a metrics expression ('${resource.property}'); PromQL text in a string property is a plain text field.`,
            },
          ],
        };
      }
      return {
        property: resource.property,
        problems: [],
        spec: {
          type: "parsedText",
          property: resource.property,
          label: record(typeof property.title === "string" ? property.title : resource.property),
          description: typeof property.description === "string" ? record(property.description) : null,
          parse: address(`${resource.basePath}/expression/parse`),
          format: address(`${resource.basePath}/expression/format`),
          ...(resource.group != null ? { group: resource.group } : {}),
          ...(resource.visible != null ? { visible: resource.visible } : {}),
        },
      };
    },
  };
}
