import { useState, type ReactNode } from "react";
import type { DashboardDocument, Path } from "./dashboard-document.js";
import { isMapping } from "./document-writer.js";
import { useEditing, type Say } from "./editor-context.js";
import { fieldWords, isTime, kindNamed, kindsFor, kindWords, type FieldSchema, type Palette } from "./editor-palette.js";
import { Choice, Issues, KindForm, MemberField, namesAt, startingValue } from "./kind-form.js";

const titled = (say: Say, name: string, values: readonly string[]): FieldSchema => ({ oneOf: values.map((value) => ({ const: value, title: say(`${name}_${value}`) })) });

/** The fields of the dashboard itself that a plain form shows; `kinds` holds only what stands within one. */
const ownFields = (say: Say): Readonly<Record<string, FieldSchema>> => ({
  tags: { type: "array" },
  timeZone: { type: "string" },
  weekStart: { ...titled(say, "weekStart", ["monday", "saturday", "sunday"]), default: "monday" },
  reloadEvery: { type: "string" },
});
const DATASET: FieldSchema = { "x-telo-ref": { kind: "SemanticLayer.Dataset" } };
const filterFields = (say: Say): Readonly<Record<string, FieldSchema>> => ({
  dataset: DATASET,
  dimension: { type: "string" },
  operator: titled(say, "operator", ["eq", "contains", "gt", "gte", "lt", "lte"]),
  parameter: { type: "string" },
});
/** What a parameter starts as, by what it holds. One that starts with nothing is neither yes nor no. */
const startsAt = (say: Say, type: string): FieldSchema =>
  type === "flag"
    ? { oneOf: [{ const: true, title: say("yes") }, { const: false, title: say("no") }] }
    : { type: type === "number" || type === "integer" ? type : "string" };
/** A parameter's schema by what it holds, a period's end being an instant. */
const PARAMETER_SCHEMAS: Readonly<Record<string, Record<string, unknown>>> = {
  text: { type: "string" },
  number: { type: "number" },
  integer: { type: "integer" },
  flag: { type: "boolean" },
  instant: { type: "string", format: "date-time" },
  day: { type: "string", format: "date" },
};

const parameterType = (schema: unknown): string | undefined => {
  if (!isMapping(schema)) return undefined;
  const { default: _default, ...type } = schema;
  return Object.keys(PARAMETER_SCHEMAS).find((name) => JSON.stringify(PARAMETER_SCHEMAS[name]) === JSON.stringify(type));
};

const list = (document: DashboardDocument, name: string): readonly unknown[] => {
  const value = document.at([name]);
  return Array.isArray(value) ? value : [];
};

/** A parameter's name for a dimension, one no parameter has. */
function freeParameter(document: DashboardDocument, wanted: string): string {
  const taken = document.at(["parameters"]);
  const has = (name: string) => isMapping(taken) && name in taken;
  if (!has(wanted)) return wanted;
  for (let count = 2; ; count += 1) if (!has(`${wanted}${count}`)) return `${wanted}${count}`;
}

/** The parameters, the control and the filters that let a viewer narrow every panel of a dataset by one of its dimensions. */
export function filteredBy(document: DashboardDocument, palette: Palette, dataset: string, dimension: string): DashboardDocument {
  const over = palette.datasets.find(({ key }) => key === dataset)!.dimensions.find(({ name }) => name === dimension)!;
  const filter = (held: DashboardDocument, operator: string, parameter: string) => held.insert(["filters"], list(held, "filters").length, { dataset, dimension, operator, parameter });
  const control = (held: DashboardDocument, value: Record<string, unknown>) => held.insert(["controls"], list(held, "controls").length, value);
  if (isTime(over)) {
    const from = freeParameter(document, "from");
    const with1 = document.set(["parameters", from], PARAMETER_SCHEMAS.instant);
    const to = freeParameter(with1, "to");
    const both = control(with1.set(["parameters", to], PARAMETER_SCHEMAS.instant), { kind: "Dashboards.DateRangeControl", from, to });
    return filter(filter(both, "gte", from), "lt", to);
  }
  const parameter = freeParameter(document, dimension);
  return filter(control(document.set(["parameters", parameter], PARAMETER_SCHEMAS[over.type === "boolean" ? "flag" : over.type]), { kind: "Dashboards.ChoiceControl", parameter, ...(over.title !== dimension && { label: over.title }), dataset, dimension }), "eq", parameter);
}

/** What the dashboard as a whole says: its title, what a viewer may change, and what that filters. */
export function DashboardSettings(): ReactNode {
  const { document, palette, edit, say } = useEditing();
  const [name, setName] = useState("");
  const parameters = document.at(["parameters"]);
  const held = isMapping(parameters) ? parameters : {};
  const plain = ownFields(say);
  const field = (key: string, title: string) => <MemberField key={key} name={key} schema={{ ...plain[key], title }} root={{}} path={[key]} required={false} />;
  return (
    <div className="telo-dashboard-form">
      <Choice
        label={say("filterBy")}
        value=""
        empty={say("filterBy")}
        options={palette.datasets.flatMap((each) => {
          const words = fieldWords(each);
          return each.dimensions.map(({ name }) => [`${each.key}/${name}`, `${each.key}: ${words.get(name)}`] as const);
        })}
        onChange={(chosen) => {
          const [dataset, dimension] = chosen.split("/") as [string, string];
          if (dimension) edit((current) => filteredBy(current, palette, dataset, dimension), { say: say("filterAdded", { name: fieldWords(palette.datasets.find(({ key }) => key === dataset)!).get(dimension)! }) });
        }}
      />
      {parameters !== undefined && !isMapping(parameters) ? (
        field("parameters", say("parameters"))
      ) : (
        <fieldset className="telo-dashboard-list">
          <legend>{say("parameters")}</legend>
          {Object.entries(held).map(([key, schema]) => {
            const type = parameterType(schema);
            return (
              <div key={key} className="telo-dashboard-item">
                {type === undefined ? (
                  <MemberField name={key} schema={{ title: key }} root={{}} path={["parameters", key]} required />
                ) : (
                  <>
                    <label className="telo-dashboard-field">
                      {key}
                      <Choice value={type} options={Object.keys(PARAMETER_SCHEMAS).map((each) => [each, say(`type_${each}`)] as const)} onChange={(next) => edit((current) => current.set(["parameters", key], PARAMETER_SCHEMAS[next]))} />
                    </label>
                    <MemberField name="default" schema={{ ...startsAt(say, type), title: say("startsAt") }} root={{}} path={["parameters", key, "default"]} required={false} />
                  </>
                )}
                <Issues path={["parameters", key]} />
                <button type="button" onClick={() => edit((current) => (Object.keys(held).length === 1 ? current.remove(["parameters"]) : current.remove(["parameters", key])))}>
                  {say("removeItem", { item: key })}
                </button>
              </div>
            );
          })}
          <span className="telo-dashboard-buttons">
            <input aria-label={say("nameIn", { list: say("parameters") })} placeholder={say("nameIn", { list: say("parameters") })} value={name} onChange={(event) => setName(event.target.value)} />
            <button
              type="button"
              disabled={!/^[A-Za-z][A-Za-z0-9_]*$/.test(name) || name in held}
              onClick={() => {
                edit((current) => current.set(["parameters", name], PARAMETER_SCHEMAS.text));
                setName("");
              }}
            >
              {say("addTo", { list: say("parameters") })}
            </button>
          </span>
          <Issues path={["parameters"]} />
        </fieldset>
      )}
      <Entries name="controls" title={say("controls")} add={(kind) => edit((current) => current.insert(["controls"], list(current, "controls").length, startingValue(kind, palette, current, ["controls", list(current, "controls").length])))} />
      <Entries name="filters" title={say("filters")} />
      {field("tags", say("tags"))}
      {field("timeZone", say("timeZone"))}
      {field("weekStart", say("weekStart"))}
      {field("reloadEvery", say("reloadEvery"))}
      <Issues path={["cells"]} />
      <Issues path={[]} />
    </div>
  );
}

/** The controls or the filters, in their order. */
function Entries({ name, title, add }: { name: "controls" | "filters"; title: string; add?: (kind: string) => void }) {
  const { document, palette, edit, say } = useEditing();
  const entries = list(document, name);
  const plain = () => {
    const [dataset] = palette.datasets;
    const [parameter] = namesAt("parameters", document, palette, []);
    edit((current) => current.insert(["filters"], entries.length, { dataset: dataset?.key ?? "", dimension: dataset?.dimensions[0]?.name ?? "", operator: "eq", parameter: parameter?.[0] ?? "" }));
  };
  const asWritten = (path: Path, words: string) => <MemberField name={name} schema={{ title: words }} root={{}} path={path} required={false} />;
  const held = document.at([name]);
  if (held !== undefined && !Array.isArray(held)) return asWritten([name], title);
  return (
    <fieldset className="telo-dashboard-list">
      <legend>{title}</legend>
      {entries.map((entry, index) => {
        const kind = isMapping(entry) && typeof entry.kind === "string" ? entry.kind : undefined;
        const item = `${kind ? kindWords(palette, kind) : title} ${index + 1}`;
        return (
          <details key={index} className="telo-dashboard-item">
            <summary>{item}</summary>
            {!isMapping(entry) || (name === "controls" && !kindNamed(palette, kind)) ? (
              asWritten([name, index], item)
            ) : name === "filters" ? (
              Object.entries(filterFields(say)).map(([key, schema]) => <MemberField key={key} name={key} schema={{ ...schema, title: say(`filter_${key}`) }} root={{}} path={["filters", index, key]} required />)
            ) : (
              <KindForm kind={kind ?? ""} path={["controls", index]} />
            )}
            <Issues path={[name, index]} />
            <span className="telo-dashboard-buttons">
              <button type="button" disabled={index === 0} onClick={() => edit((current) => current.move([name, index], [name], index - 1))}>
                {say("moveUp")}
              </button>
              <button type="button" onClick={() => edit((current) => (entries.length === 1 ? current.remove([name]) : current.remove([name, index])))}>
                {say("removeItem", { item })}
              </button>
            </span>
          </details>
        );
      })}
      {add ? (
        <Choice label={say("addTo", { list: title })} value="" empty={say("addTo", { list: title })} options={kindsFor(palette, "Dashboards.Control").map((each) => [each.kind, each.title] as const)} onChange={(kind) => kind !== "" && add(kind)} />
      ) : (
        <button type="button" onClick={plain}>
          {say("addTo", { list: title })}
        </button>
      )}
      <Issues path={[name]} />
    </fieldset>
  );
}

/** A dashboard to begin with. */
export const NEW_DASHBOARD = (name: string, title: string): Record<string, unknown> => ({ kind: "Dashboards.Dashboard", name, title, cells: [] });
