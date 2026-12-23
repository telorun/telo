import { toPlainJson } from "@telorun/sdk";
import { canonicalDigest } from "./canonical-json.js";

/** A `Crawl.SiteDefinition` as it is stored and digested: plain JSON, as written. */
export type SiteDefinition = Record<string, unknown> & { name: string };

/** One problem found in a definition, its pointer into it. */
export interface Issue {
  pointer: string;
  code: string;
  message: string;
}

/** The crawler maps a definition names keys of. */
export type KeyMap = "handlers" | "linkFilters" | "credentials" | "clients" | "renderers";

/** A place in a definition naming a key of one of the crawler's maps. */
export interface KeySlot {
  pointer: string;
  map: KeyMap;
  key: string;
}

/** The definition an operation's `site` input holds, as plain JSON: URLs and durations as their text. */
export function definitionOf(input: unknown): SiteDefinition {
  return toPlainJson(input) as SiteDefinition;
}

/** The hex SHA-256 of a definition's canonical text: equal definitions, equal digests. */
export function definitionDigest(definition: SiteDefinition): string {
  return canonicalDigest(definition);
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** Every place the definition names a key of the crawler's maps, in document order. */
export function keySlots(definition: SiteDefinition): KeySlot[] {
  const slots: KeySlot[] = [];
  const links = record(definition.links);
  if (typeof links?.filter === "string") slots.push({ pointer: "/links/filter", map: "linkFilters", key: links.filter });
  if (typeof definition.credential === "string") slots.push({ pointer: "/credential", map: "credentials", key: definition.credential });
  if (typeof definition.client === "string") slots.push({ pointer: "/client", map: "clients", key: definition.client });
  const render = record(definition.render);
  if (typeof render?.renderer === "string") slots.push({ pointer: "/render/renderer", map: "renderers", key: render.renderer });
  const pageTypes = Array.isArray(definition.pageTypes) ? definition.pageTypes : [];
  pageTypes.forEach((pageType, index) => {
    const handler = record(pageType)?.handler;
    if (typeof handler === "string") slots.push({ pointer: `/pageTypes/${index}/handler`, map: "handlers", key: handler });
  });
  return slots;
}

/** A string as YAML reads it back unchanged: `!literal` when it holds what an untagged string would interpolate. */
function text(value: string): string {
  return value.includes("${{") ? `!literal ${JSON.stringify(value)}` : JSON.stringify(value);
}

/** A plain JSON value in YAML flow style, every string quoted. */
function flow(value: unknown): string {
  if (typeof value === "string") return text(value);
  if (Array.isArray(value)) return `[${value.map(flow).join(", ")}]`;
  const members = record(value);
  if (members) {
    return `{${Object.entries(members)
      .filter(([, member]) => member !== undefined)
      .map(([key, member]) => `${JSON.stringify(key)}: ${flow(member)}`)
      .join(", ")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** CEL source written as the expression a declared site writes with `!cel`. */
function condition(source: unknown): string {
  return `!cel ${JSON.stringify(String(source))}`;
}

function linksFlow(links: Record<string, unknown>): string {
  const members = Object.entries(links)
    .filter(([key, member]) => key !== "filter" && member !== undefined)
    .map(([key, member]) => `${JSON.stringify(key)}: ${key === "follow" ? condition(member) : flow(member)}`);
  return `{${members.join(", ")}}`;
}

function pageTypeFlow(pageType: Record<string, unknown>): string {
  const members: string[] = [];
  for (const [key, member] of Object.entries(pageType)) {
    if (member === undefined || key === "handler") continue;
    if (key === "match" && record(member)) {
      const match = Object.entries(record(member)!)
        .filter(([, value]) => value !== undefined)
        .map(([name, value]) => `${JSON.stringify(name)}: ${name === "when" ? condition(value) : flow(value)}`);
      members.push(`"match": {${match.join(", ")}}`);
    } else if (key === "extract" && record(member)) {
      members.push(`"extract": {"kind": "Html.Extraction", "fields": ${flow(record(member)!.fields)}}`);
    } else {
      members.push(`${JSON.stringify(key)}: ${flow(member)}`);
    }
  }
  return `{${members.join(", ")}}`;
}

/**
 * The definition as the `Crawl.Site` declaration it stands for. Every pointer
 * into the definition is the same pointer into the document; the crawler and
 * every key slot are left out, filled by stand-ins. A condition is `!cel` over
 * its source, an extraction an inline `Html.Extraction`.
 */
export function siteDocument(definition: SiteDefinition): string {
  const lines = ["kind: Self.Site"];
  for (const [key, member] of Object.entries(definition)) {
    if (member === undefined || key === "credential" || key === "client") continue;
    if (key === "links" && record(member)) lines.push(`links: ${linksFlow(record(member)!)}`);
    else if (key === "render" && record(member)) lines.push(`render: ${flow({ ...record(member), renderer: undefined })}`);
    else if (key === "pageTypes" && Array.isArray(member)) {
      lines.push(`pageTypes: [${member.map((pageType) => pageTypeFlow(record(pageType) ?? {})).join(", ")}]`);
    } else lines.push(`${key}: ${flow(member)}`);
  }
  return `${lines.join("\n")}\n`;
}
