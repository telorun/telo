import { useId, useState, type ReactNode } from "react";
import { DocumentError, type DashboardDocument, type Path } from "./dashboard-document.js";
import { pointerOf } from "./dashboard-layout.js";
import { cel, Expression, isMapping } from "./document-writer.js";
import { useEditing } from "./editor-context.js";
import { catalogSection, fieldShape, fieldWords, isTime, kindNamed, kindsFor, resolvedSchema, type FieldSchema, type FieldShape, type Named, type NameSource, type Palette, type SlotKinds } from "./editor-palette.js";

const listed = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const texts = (value: unknown): string[] => listed(value).filter((item): item is string => typeof item === "string");

/** The fields a row holds where a chart or a mark stands: what the nearest question asks for. */
function rowFields(document: DashboardDocument, palette: Palette, path: Path): readonly Named[] {
  for (let depth = path.length; depth > 0; depth -= 1) {
    const query = document.at([...path.slice(0, depth), "query"]);
    if (!isMapping(query)) continue;
    const dataset = palette.datasets.find(({ key }) => key === query.dataset);
    const words = dataset && fieldWords(dataset);
    return [...texts(query.dimensions), ...texts(query.measures)].map((name) => [name, words?.get(name) ?? name]);
  }
  return [];
}

/** The dataset the names at a place are of: that of the question around it, or beside it. */
function datasetAt(document: DashboardDocument, path: Path): unknown {
  for (let depth = path.length; depth > 0; depth -= 1) {
    const holder = document.at(path.slice(0, depth));
    if (isMapping(holder) && holder.dataset !== undefined) return holder.dataset;
  }
  return undefined;
}

/** The names that may stand at a place. */
export function namesAt(source: NameSource, document: DashboardDocument, palette: Palette, path: Path): readonly Named[] {
  const dataset = palette.datasets.find(({ key }) => key === datasetAt(document, path));
  const same = (name: string): Named => [name, name];
  switch (source) {
    case "dimensions":
    case "timeDimensions":
    case "measures": {
      if (!dataset) return [];
      const words = fieldWords(dataset);
      const fields = source === "measures" ? dataset.measures : source === "dimensions" ? dataset.dimensions : dataset.dimensions.filter(isTime);
      return fields.map(({ name }) => [name, words.get(name)!]);
    }
    case "selected":
      return rowFields(document, palette, path);
    case "parameters": {
      const parameters = document.at(["parameters"]);
      return isMapping(parameters) ? Object.keys(parameters).map(same) : [];
    }
    case "periods":
      return listed(document.at([...path.slice(0, -1), "presets", "items"])).flatMap((item) => (isMapping(item) && typeof item.name === "string" ? [same(item.name)] : []));
    default:
      return palette[source].map(({ key }) => same(key));
  }
}

/** What the server refuses at a place, or beneath it where the form goes no deeper. */
export function Issues({ path, beneath = false }: { path: Path; beneath?: boolean }): ReactNode {
  const { issues } = useEditing();
  const pointer = pointerOf(path);
  const found = issues.filter((issue) => issue.pointer === pointer || (beneath && issue.pointer.startsWith(`${pointer}/`)));
  return found.map((issue, index) => (
    <p key={index} className="telo-dashboard-issue">
      {issue.message}
    </p>
  ));
}

function Field({ label, hint, path, beneath, children }: { label: string; hint?: string; path: Path; beneath?: boolean; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="telo-dashboard-field" data-pointer={pointerOf(path)}>
      <label htmlFor={id} title={hint}>
        {label}
      </label>
      {children(id)}
      <Issues path={path} beneath={beneath} />
    </div>
  );
}

export function Choice({ id, value, options, onChange, empty, label, disabled }: { id?: string; value: string; options: readonly (string | Named)[]; onChange: (value: string) => void; empty?: string; label?: string; disabled?: boolean }) {
  const named = options.map((option) => (typeof option === "string" ? ([option, option] as const) : option));
  const known = value === "" || named.some(([key]) => key === value);
  return (
    <select id={id} value={value} aria-label={label} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      {(empty !== undefined || value === "") && <option value="">{empty ?? "—"}</option>}
      {!known && <option value={value}>{value}</option>}
      {named.map(([key, words]) => (
        <option key={key} value={key}>
          {words}
        </option>
      ))}
    </select>
  );
}

/** What an expression may read of the row, each by its name with what it is called. */
function RowNames({ path }: { path: Path }) {
  const { document, palette } = useEditing();
  const fields = rowFields(document, palette, path);
  if (fields.length === 0) return null;
  return (
    <ul className="telo-dashboard-row-names telo-dashboard-muted">
      {fields.map(([name, words]) => (
        <li key={name}>
          <code>row.{name}</code>
          {words !== name && ` ${words}`}
        </li>
      ))}
    </ul>
  );
}

/** YAML of one's own, for what no other field shows; put into the document once it is left, and kept beside it for as long as it cannot be read. */
export function SourceField({ id, label, path, placeholder }: { id: string; label: string; path: Path; placeholder?: string }) {
  const { document, unread, keep, edit, say } = useEditing();
  const written = document.source(path);
  const key = document.places.keyOf(path);
  const typed = unread.get(key);
  const text = typed?.text ?? written;
  const leave = () => {
    if (!typed) return;
    try {
      const next = text.trim() === "" ? document.remove(path) : document.setSource(path, text);
      edit(() => next, { takes: key });
    } catch (error) {
      if (!(error instanceof DocumentError)) throw error;
      keep(key, { text, label, reason: error.tooMuch ? say("tooMuch") : say("notReadable", { reason: error.message }) });
    }
  };
  return (
    <>
      <textarea
        id={id}
        className="telo-dashboard-source"
        rows={Math.min(12, text.split("\n").length + 1)}
        placeholder={placeholder}
        spellCheck={false}
        value={text}
        aria-invalid={typed?.reason !== undefined || undefined}
        onChange={(event) => keep(key, event.target.value === written ? undefined : { text: event.target.value, label })}
        onBlur={leave}
      />
      {typed?.reason !== undefined && (
        <>
          <p className="telo-dashboard-issue">{typed.reason}</p>
          <button type="button" onClick={() => keep(key, undefined)}>
            {say("discardText", { item: label })}
          </button>
        </>
      )}
    </>
  );
}

/** What a typed fixed value of a channel is. */
const fixedValue = (text: string): unknown => (/^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : text);

/** A visual property: a field of the row, a fixed value, or an expression. */
function ChannelField({ id, path, value }: { id: string; path: Path; value: unknown }) {
  const { document, palette, edit, say } = useEditing();
  const fields = rowFields(document, palette, path);
  const read = value instanceof Expression && value.tag === "cel" ? /^row\.(\w+)$/.exec(value.source)?.[1] : undefined;
  const mode = value === undefined ? "" : read !== undefined && fields.some(([name]) => name === read) ? `row.${read}` : value instanceof Expression ? "expression" : "fixed";
  const typing = pointerOf(path);
  const choose = (next: string) => {
    if (next === "") return edit((held) => held.remove(path));
    if (next === "fixed") return edit((held) => held.set(path, 0));
    edit((held) => held.set(path, cel(next === "expression" ? (value instanceof Expression ? value.source : fields[0] ? `row.${fields[0][0]}` : "null") : next)));
    if (next === "expression") setWriting(true);
  };
  const [writing, setWriting] = useState(false);
  const shown = writing && value instanceof Expression ? "expression" : mode;
  return (
    <>
      <Choice
        id={id}
        value={shown}
        empty={say("none")}
        options={[...fields.map(([name, words]) => [`row.${name}`, words] as const), ["fixed", say("fixedValue")], ["expression", say("expression")]]}
        onChange={(next) => {
          setWriting(false);
          choose(next);
        }}
      />
      {shown === "fixed" && <input aria-label={say("fixedValue")} value={String(value)} onChange={(event) => edit((held) => held.set(path, fixedValue(event.target.value)), { typing })} />}
      {shown === "expression" && value instanceof Expression && (
        <>
          <input aria-label={say("expression")} className="telo-dashboard-source" spellCheck={false} value={value.source} onChange={(event) => edit((held) => held.set(path, new Expression(value.tag, event.target.value)), { typing })} />
          <RowNames path={path} />
        </>
      )}
    </>
  );
}

/** Names chosen from a list, each on or off, in the order they were chosen. */
function NamesField({ path, value, names, label }: { path: Path; value: unknown; names: readonly Named[]; label: string }) {
  const { edit, say } = useEditing();
  const chosen = texts(value);
  const words = new Map(names);
  const all = [...chosen, ...names.map(([name]) => name).filter((name) => !chosen.includes(name))];
  return (
    <fieldset className="telo-dashboard-names" data-pointer={pointerOf(path)}>
      <legend>{label}</legend>
      {all.length === 0 && <span className="telo-dashboard-muted">{say("nothingToChoose")}</span>}
      {all.map((name) => (
        <label key={name}>
          <input
            type="checkbox"
            checked={chosen.includes(name)}
            onChange={(event) => {
              const next = event.target.checked ? [...chosen, name] : chosen.filter((each) => each !== name);
              edit((held) => withNames(held, path, next));
            }}
          />
          {words.get(name) ?? name}
        </label>
      ))}
      <Issues path={path} beneath />
    </fieldset>
  );
}

/** A list of names holding just these: those it had stay as they are written, the new ones after them. */
function withNames(document: DashboardDocument, path: Path, names: readonly string[]): DashboardDocument {
  if (names.length === 0) return document.remove(path);
  const held = document.at(path);
  if (!Array.isArray(held) || !held.some((name) => names.includes(name))) return document.set(path, names);
  const kept = held.reduceRight<DashboardDocument>((next, name, index) => (names.includes(name) ? next : next.remove([...path, index])), document);
  return names.filter((name) => !held.includes(name)).reduce((next, name) => next.insert(path, listed(next.at(path)).length, name), kept);
}

/** The least a declaration of a kind holds: its required fields, chosen where one choice stands out. */
export function startingValue(kind: string, palette: Palette, document: DashboardDocument, path: Path): Record<string, unknown> {
  const schema = kindNamed(palette, kind)?.schema ?? {};
  const entries = (schema.required ?? []).map((name) => [name, startingMember(schema.properties?.[name] ?? {}, schema, palette, document, [...path, name])] as const);
  return { kind, ...Object.fromEntries(entries.filter(([, value]) => value !== undefined)) };
}

function startingMember(written: FieldSchema, root: FieldSchema, palette: Palette, document: DashboardDocument, path: Path): unknown {
  const shape = fieldShape(written, root, pointerOf(path));
  const schema = resolvedSchema(written, root);
  switch (shape.as) {
    case "channel": {
      const [field] = rowFields(document, palette, path);
      return field === undefined ? 0 : cel(`row.${field[0]}`);
    }
    case "names": {
      const name = namesAt(shape.of, document, palette, path)[0]?.[0];
      return shape.many ? (name === undefined ? [] : [name]) : name;
    }
    case "kind": {
      const [first] = kindsFor(palette, shape.slot);
      return first && startingValue(first.kind, palette, document, path);
    }
    case "choice":
      return schema.default ?? shape.options[0]?.const;
    case "list":
      return [startingMember(shape.item, root, palette, document, [...path, 0])];
    case "fields":
      return Object.fromEntries((schema.required ?? []).map((name) => [name, startingMember(shape.properties[name]!, root, palette, document, [...path, name])]));
    case "entries":
      return {};
    case "number":
      return schema.default ?? schema.minimum ?? 0;
    case "flag":
      return false;
    case "cells":
      return [];
    default:
      return "";
  }
}

const moreNames = (document: DashboardDocument, panel: Path, parameter: unknown, dropped: unknown): string[] => {
  const kept = texts(document.at([...panel, "unfilteredBy"])).filter((name) => name !== dropped);
  return typeof parameter === "string" && parameter !== "" && !kept.includes(parameter) ? [...kept, parameter] : kept;
};

/** A chart keeping the values it lets a viewer press is left unfiltered by the parameter pressing one writes. */
function pressedKeeps(document: DashboardDocument, selection: Path, before: unknown): DashboardDocument {
  const value = document.at(selection);
  const chart = selection.lastIndexOf("chart");
  if (chart < 0) return document;
  const panel = selection.slice(0, chart);
  const pressed = isMapping(value) && value.kind === "Visualization.PointSelection" ? value.parameter : undefined;
  const names = moreNames(document, panel, pressed, before);
  return withNames(document, [...panel, "unfilteredBy"], names);
}

const selectionAt = (path: Path): Path | undefined => {
  const at = path.lastIndexOf("selections");
  return at < 0 || path.length < at + 2 ? undefined : path.slice(0, at + 2);
};
const pressedParameter = (document: DashboardDocument, selection: Path): unknown => {
  const value = document.at(selection);
  return isMapping(value) && value.kind === "Visualization.PointSelection" ? value.parameter : undefined;
};

/** Whether a field can show a value. One it cannot is shown as its author wrote it, so that no key pressed replaces it. */
function shows(shape: FieldShape, value: unknown): boolean {
  if (value === undefined) return true;
  switch (shape.as) {
    case "channel":
      return value instanceof Expression || typeof value !== "object";
    case "text":
    case "words":
      return typeof value === "string";
    case "number":
      return typeof value === "number";
    case "flag":
      return typeof value === "boolean";
    case "choice":
      return typeof value !== "object" || shape.options.some((option) => option.const === value);
    case "names":
      return shape.many ? Array.isArray(value) && value.every((name) => typeof name === "string") : typeof value === "string";
    case "list":
      return Array.isArray(value);
    case "fields":
    case "entries":
      return isMapping(value);
    case "kind":
      return !(value instanceof Expression);
    case "cells":
      return true;
    case "source":
      return false;
  }
}

/** The field of one member of a declaration. */
export function MemberField({ name, schema: written, root, path, required }: { name: string; schema: FieldSchema; root: FieldSchema; path: Path; required: boolean }): ReactNode {
  const { document, palette, edit, say } = useEditing();
  const schema = resolvedSchema(written, root);
  const label = schema.title ?? name;
  const hint = schema.description;
  const value = document.at(path);
  const pointer = pointerOf(path);
  const shape = fieldShape(written, root, pointer);
  const typing = pointer;
  // What the field is as long as nothing is written, said where it would stand empty.
  const usual = schema.default;
  const placeholder = usual === undefined || usual === null ? undefined : typeof usual === "string" ? usual : JSON.stringify(usual);
  const put = (next: unknown, typed = false) =>
    edit((held) => {
      const before = selectionAt(path);
      const dropped = before && pressedParameter(held, before);
      const after = next === undefined ? held.remove(path) : held.set(path, next);
      return before ? pressedKeeps(after, before, dropped) : after;
    }, typed ? { typing } : {});
  const field = (content: (id: string) => ReactNode, beneath = true) => (
    <Field label={label} hint={hint} path={path} beneath={beneath}>
      {content}
    </Field>
  );
  const source = () =>
    field((id) => (
      <>
        <SourceField id={id} label={label} path={path} placeholder={placeholder} />
        {value instanceof Expression && <RowNames path={path} />}
      </>
    ));
  if (shape.as === "source" || !shows(shape, value)) return source();
  switch (shape.as) {
    case "cells":
      return null;
    case "channel":
      return field((id) => <ChannelField id={id} path={path} value={value} />);
    case "text":
      return field((id) =>
        name === "text" ? (
          <textarea id={id} rows={6} value={(value as string | undefined) ?? ""} onChange={(event) => put(event.target.value, true)} />
        ) : (
          <input id={id} placeholder={placeholder} value={(value as string | undefined) ?? ""} onChange={(event) => put(event.target.value === "" && !required ? undefined : event.target.value, true)} />
        ),
      );
    case "words":
      return field((id) => <input id={id} placeholder={placeholder} value={(value as string | undefined) ?? ""} onChange={(event) => put(event.target.value === "" && !required ? undefined : event.target.value, true)} />);
    case "number":
      return field((id) => (
        <input
          id={id}
          type="number"
          step={shape.whole ? 1 : "any"}
          min={schema.minimum}
          max={schema.maximum}
          placeholder={placeholder}
          value={(value as number | undefined) ?? ""}
          onChange={(event) => put(event.target.value === "" ? undefined : Number(event.target.value), true)}
        />
      ));
    case "flag":
      return (
        <div className="telo-dashboard-field" data-pointer={pointer}>
          <label className="telo-dashboard-check" title={hint}>
            <input type="checkbox" checked={(value ?? usual) === true} onChange={(event) => put(!required && event.target.checked === usual ? undefined : event.target.checked)} />
            {label}
          </label>
          <Issues path={path} />
        </div>
      );
    case "choice":
      return field((id) => <Choice id={id} value={String(value ?? usual ?? "")} empty={required || usual !== undefined ? undefined : say("asUsual")} options={shape.options.map((option) => [String(option.const), option.title] as const)} onChange={(next) => put(!required && next === String(usual ?? "") ? undefined : shape.options.find((option) => String(option.const) === next)?.const)} />);
    case "names": {
      const names = namesAt(shape.of, document, palette, path);
      if (shape.many) return <NamesField path={path} value={value} names={names} label={label} />;
      return field((id) => <Choice id={id} value={typeof value === "string" ? value : ""} empty={required ? undefined : say("none")} options={names} onChange={(next) => put(next === "" ? undefined : next)} />);
    }
    case "kind":
      return <KindField label={label} hint={hint} slot={shape.slot} path={path} required={required} />;
    case "list":
      return <ListField label={label} hint={hint} item={shape.item} most={schema.maxItems} root={root} path={path} />;
    case "entries":
      return <EntriesField label={label} hint={hint} item={shape.item} of={shape.of} root={root} path={path} />;
    case "fields":
      return (
        <details className="telo-dashboard-group" open={required || value !== undefined}>
          <summary title={hint}>{label}</summary>
          <MemberFields properties={shape.properties} required={schema.required} root={root} path={path} />
          <Issues path={path} />
        </details>
      );
  }
}

export function MemberFields({ properties, required = [], root, path, without = [] }: { properties: Readonly<Record<string, FieldSchema>>; required?: readonly string[]; root: FieldSchema; path: Path; without?: readonly string[] }): ReactNode {
  return Object.entries(properties)
    .filter(([name]) => !without.includes(name))
    .map(([name, schema]) => <MemberField key={name} name={name} schema={schema} root={root} path={[...path, name]} required={required.includes(name)} />);
}

/** A declaration of a kind chosen from those a slot takes, with the form of that kind. */
export function KindField({ label, hint, slot, path, required }: { label: string; hint?: string; slot: SlotKinds; path: Path; required: boolean }) {
  const { document, palette, edit, say } = useEditing();
  const value = document.at(path);
  const kinds = kindsFor(palette, slot);
  const kind = isMapping(value) && typeof value.kind === "string" ? value.kind : "";
  const id = useId();
  if (value !== undefined && (kind === "" || !kindNamed(palette, kind))) {
    return (
      <Field label={label} hint={hint} path={path} beneath>
        {(field) => <SourceField id={field} label={label} path={path} />}
      </Field>
    );
  }
  return (
    <div className="telo-dashboard-kind" data-pointer={pointerOf(path)}>
      <label htmlFor={id} title={hint}>
        {label}
      </label>
      <Choice id={id} value={kind} empty={required ? undefined : say("asUsual")} options={kinds.map((each) => [each.kind, each.title] as const)} onChange={(next) => edit((held) => (next === "" ? held.remove(path) : ofKind(held, path, kept(next, value, startingValue(next, palette, held, path), palette))))} />
      <Issues path={path} />
      {kind !== "" && <KindForm kind={kind} path={path} />}
    </div>
  );
}

/** What a declaration keeps when its kind changes: every member the new kind has too. */
function kept(kind: string, before: unknown, start: Record<string, unknown>, palette: Palette): Record<string, unknown> {
  const known = kindNamed(palette, kind)?.schema.properties ?? {};
  const same = isMapping(before) ? Object.entries(before).filter(([name]) => name !== "kind" && name in known) : [];
  return { ...start, ...Object.fromEntries(same) };
}

/** A declaration put in place of another, what both hold staying as it is written. */
function ofKind(document: DashboardDocument, path: Path, next: Record<string, unknown>): DashboardDocument {
  const held = document.at(path);
  if (!isMapping(held)) return document.set(path, next);
  const kept = Object.keys(held).filter((name) => !(name in next)).reduce((left, name) => left.remove([...path, name]), document);
  return Object.entries(next).reduce((left, [name, member]) => left.set([...path, name], member), kept);
}

/** The form of a kind, generated from its schema. The settings of a mark or chart of another library are those it publishes. */
export function KindForm({ kind, path, without }: { kind: string; path: Path; without?: readonly string[] }): ReactNode {
  const { document, palette } = useEditing();
  const known = kindNamed(palette, kind);
  if (!known) return null;
  const { schema } = known;
  const published = kind === "Visualization.CustomMark" ? palette.marks.find(({ key }) => key === document.at([...path, "mark"])) : kind === "Visualization.CustomChart" ? palette.charts.find(({ key }) => key === document.at([...path, "chart"])) : undefined;
  const properties = { ...schema.properties, ...(published && { props: { ...published.props, title: schema.properties?.props?.title } }) };
  return (
    <div className="telo-dashboard-form">
      {known.description && <p className="telo-dashboard-muted">{known.description}</p>}
      <MemberFields properties={properties} required={schema.required} root={schema} path={path} without={without} />
    </div>
  );
}

/** A list, each item with its own form. */
function ListField({ label, hint, item, most, root, path }: { label: string; hint?: string; item: FieldSchema; most?: number; root: FieldSchema; path: Path }) {
  const { document, palette, edit, say } = useEditing();
  const list = listed(document.at(path));
  const full = most !== undefined && list.length >= most;
  const slot = resolvedSchema(item, root)["x-telo-ref"]?.kind;
  const add = (kind?: string) =>
    edit((held) => {
      const at = [...path, list.length];
      const value = kind === undefined ? startingMember(item, root, palette, held, at) : startingValue(kind, palette, held, at);
      const added = held.insert(path, list.length, value);
      return path.at(-1) === "selections" ? pressedKeeps(added, at, undefined) : added;
    });
  return (
    <fieldset className="telo-dashboard-list" data-pointer={pointerOf(path)}>
      <legend title={hint}>{label}</legend>
      {list.map((_, index) => (
        <div key={index} className="telo-dashboard-item">
          <MemberField name={`${label} ${index + 1}`} schema={{ ...item, title: `${label} ${index + 1}` }} root={root} path={[...path, index]} required />
          <span className="telo-dashboard-buttons">
            <button type="button" disabled={index === 0} onClick={() => edit((held) => held.move([...path, index], path, index - 1))}>
              {say("moveUp")}
            </button>
            <button
              type="button"
              onClick={() =>
                edit((held) => {
                  const dropped = path.at(-1) === "selections" ? pressedParameter(held, [...path, index]) : undefined;
                  const left = list.length === 1 ? held.remove(path) : held.remove([...path, index]);
                  return dropped === undefined ? left : pressedKeeps(left, [...path, list.length], dropped);
                })
              }
            >
              {say("removeItem", { item: `${label} ${index + 1}` })}
            </button>
          </span>
        </div>
      ))}
      {slot !== undefined && !catalogSection(slot) ? (
        <Choice label={say("addTo", { list: label })} disabled={full} value="" empty={say("addTo", { list: label })} options={kindsFor(palette, slot).map(({ kind, title }) => [kind, title] as const)} onChange={(kind) => kind !== "" && add(kind)} />
      ) : (
        <button type="button" disabled={full} onClick={() => add()}>
          {say("addTo", { list: label })}
        </button>
      )}
      <Issues path={path} />
    </fieldset>
  );
}

/** A map from names to values: the grain of each time, the channels of a published mark. */
function EntriesField({ label, hint, item, of, root, path }: { label: string; hint?: string; item: FieldSchema; of?: NameSource; root: FieldSchema; path: Path }) {
  const { document, palette, edit, say } = useEditing();
  const value = document.at(path);
  const held = isMapping(value) ? value : {};
  const [name, setName] = useState("");
  const names = of && namesAt(of, document, palette, path);
  const offered = names?.filter(([each]) => !(each in held));
  const words = new Map(names);
  const add = (key: string) => {
    if (key === "") return;
    edit((current) => current.set([...path, key], startingMember(item, root, palette, current, [...path, key])));
    setName("");
  };
  if (of && offered?.length === 0 && Object.keys(held).length === 0) return null;
  return (
    <fieldset className="telo-dashboard-list" data-pointer={pointerOf(path)}>
      <legend title={hint}>{label}</legend>
      {Object.keys(held).map((key) => (
        <div key={key} className="telo-dashboard-item">
          <MemberField name={key} schema={{ ...item, title: words.get(key) ?? key }} root={root} path={[...path, key]} required />
          <button type="button" onClick={() => edit((current) => (Object.keys(held).length === 1 && of ? current.remove(path) : current.remove([...path, key])))}>
            {say("removeItem", { item: words.get(key) ?? key })}
          </button>
        </div>
      ))}
      {offered ? (
        offered.length > 0 && <Choice label={say("addTo", { list: label })} value="" empty={say("addTo", { list: label })} options={offered} onChange={add} />
      ) : (
        <span className="telo-dashboard-buttons">
          <input aria-label={say("nameIn", { list: label })} placeholder={say("nameIn", { list: label })} value={name} onChange={(event) => setName(event.target.value)} />
          <button type="button" disabled={name === ""} onClick={() => add(name)}>
            {say("addTo", { list: label })}
          </button>
        </span>
      )}
      <Issues path={path} />
    </fieldset>
  );
}
