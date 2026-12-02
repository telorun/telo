// Answers a range of one week over a date property, or why it cannot filter it.

// A label read off the model or written here is a text record of its words, of
// no language in particular: the renderer looks it up as written.
const words = (text) => ({ text: text.replace(/[\\{}]/g, (character) => `\\${character}`), context: null, lang: "und", computed: false });

// The weeks a bar's preset may set the filter to, by name.
const WEEKS = [
  { name: "thisWeek", label: words("This week"), from: { period: "week", offset: 0 }, to: { period: "week", offset: 0 } },
  { name: "lastWeek", label: words("Last week"), from: { period: "week", offset: -1 }, to: { period: "week", offset: -1 } },
];

export const WeekFilter = {
  async create(resource) {
    return {
      async invoke({ model, presetValues }) {
        const name = resource.property;
        const property = model.properties?.[name];
        const problems = [];
        if (property?.format !== "date") {
          problems.push({ code: "WEEKS_PROPERTY_NOT_DATE", message: `filters a property that is not a 'date' ('${name}').` });
        }
        const unoffered = presetValues.find((value) => !WEEKS.some((week) => week.name === value));
        if (unoffered !== undefined) {
          problems.push({
            code: "UI_FILTER_PRESET_VALUE_INVALID",
            message: `is set by a preset of the bar to a week it does not offer ('${String(unoffered)}').`,
          });
        }
        if (problems.length > 0) return { property: name, sends: [], problems };
        return {
          property: name,
          sends: [
            { property: name, operator: "gte" },
            { property: name, operator: "lte" },
          ],
          problems,
          spec: {
            type: "dateRange",
            property: name,
            label: words(property.title ?? name),
            schema: property,
            format: "date",
            pinned: resource.pinned === true,
            presets: { items: WEEKS, default: null, initialPins: WEEKS.map((week) => week.name), weekStart: "monday", state: null },
            default: null,
            maximumLength: { unit: "week", count: 1 },
            weekNumbers: true,
            surface: { type: "popover", side: "bottom", align: "start", dismiss: { escape: true, outside: true } },
          },
        };
      },
    };
  },
};
