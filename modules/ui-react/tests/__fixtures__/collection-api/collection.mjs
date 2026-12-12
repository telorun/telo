// A hand-written collection that speaks the collection contract a listing
// reads — facets, the `absent` operator and `search` included. The logic is a plain function of a request, so a test can call it
// with no server; the mount below puts it on one.

const OPERATORS = ["contains", "gt", "gte", "lt", "lte", "in", "absent"];

/** A validation problem with one issue, as an `Http.Api` answers one. */
const invalid = (pointer, keyword, params = {}) => ({
  status: 400,
  body: {
    type: "about:blank",
    title: "Bad Request",
    status: 400,
    detail: "The request is not valid.",
    code: "ERR_INPUT_INVALID",
    data: { issues: [{ pointer, keyword, params }] },
  },
});

/** A failure with no code: the bare problem of its status. */
const bare = (status, title) => ({ status, body: { type: "about:blank", title, status } });

const compare = (a, b) => (typeof a === "number" && typeof b === "number" ? a - b : String(a ?? "").localeCompare(String(b ?? "")));

/** A JSON merge patch (RFC 7396): an object member merges, `null` removes, anything else replaces. */
function mergePatch(target, patch) {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const merged = target !== null && typeof target === "object" && !Array.isArray(target) ? { ...target } : {};
  for (const [name, value] of Object.entries(patch)) {
    if (value === null) delete merged[name];
    else merged[name] = mergePatch(merged[name], value);
  }
  return merged;
}

/** `{ handle({ method, path, query, body, ifMatch }) → { status, body, headers? } }` over `rows`,
 *  where `path` is what follows the base path and `query` a URLSearchParams.
 *  An `etags` collection answers each record with a strong `ETag` and refuses a
 *  `PATCH`, `PUT` or `DELETE` whose `If-Match` is not the record's. */
export function createCollection(seed, required = [], { etags = true } = {}) {
  let rows = seed.map((row) => ({ ...row }));
  let nextId = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1;
  const properties = () => new Set(rows.flatMap((row) => Object.keys(row)).concat(required, ["id"]));

  const list = (query) => {
    const limit = query.has("limit") ? Number(query.get("limit")) : 25;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return invalid("/query/limit", "invalid");
    let selected = [...rows].sort((a, b) => compare(a.id, b.id));
    const names = [...new Set(query.keys())];
    for (const name of names) {
      // Keys beginning `_telo` are the renderer's own.
      if (["limit", "cursor", "sort", "facet"].includes(name) || name.startsWith("_telo")) continue;
      // The search matches a record when any of its text properties contains the text.
      if (name === "search") {
        const text = query.get("search").toLowerCase();
        selected = selected.filter((row) => Object.values(row).some((value) => typeof value === "string" && value.toLowerCase().includes(text)));
        continue;
      }
      const dot = name.lastIndexOf(".");
      const operator = dot > 0 && OPERATORS.includes(name.slice(dot + 1)) ? name.slice(dot + 1) : "eq";
      const property = operator === "eq" ? name : name.slice(0, dot);
      if (!properties().has(property)) return invalid(`/query/${name.replace(/~/g, "~0").replace(/\//g, "~1")}`, "additionalProperties", { additionalProperty: name });
      const values = query.getAll(name);
      const against = (row) => (typeof row[property] === "number" ? Number(values[0]) : values[0]);
      selected = selected.filter((row) => {
        const value = row[property];
        if (operator === "eq") return String(value) === values[0];
        if (operator === "in") return values.includes(String(value));
        if (operator === "absent") return (value === null || value === undefined) === (values[0] === "true");
        if (operator === "contains") return String(value ?? "").toLowerCase().includes(values[0].toLowerCase());
        const order = compare(value, against(row));
        return operator === "gt" ? order > 0 : operator === "gte" ? order >= 0 : operator === "lt" ? order < 0 : order <= 0;
      });
    }
    if (query.has("facet")) {
      // The present values of one property under the filters, with their counts, paged.
      const property = query.get("facet");
      if (!properties().has(property)) return invalid("/query/facet", "invalid");
      const counts = new Map();
      for (const row of selected) {
        const value = row[property];
        if (value === null || value === undefined) continue;
        const known = [...counts.keys()].find((each) => each === value);
        counts.set(known ?? value, (counts.get(known ?? value) ?? 0) + 1);
      }
      const values = [...counts].sort(([a], [b]) => compare(a, b)).map(([value, count]) => ({ value, count }));
      const from = query.has("cursor") ? Number(Buffer.from(query.get("cursor"), "base64url").toString()) : 0;
      const to = from + limit;
      return { status: 200, body: { values: values.slice(from, to), next: to < values.length ? Buffer.from(String(to)).toString("base64url") : null } };
    }
    if (query.has("sort")) {
      const sort = query.get("sort");
      const property = sort.replace(/^-/, "");
      if (!properties().has(property)) return invalid("/query/sort", "invalid");
      selected.sort((a, b) => compare(a[property], b[property]) * (sort.startsWith("-") ? -1 : 1));
    }
    const offset = query.has("cursor") ? Number(Buffer.from(query.get("cursor"), "base64url").toString()) : 0;
    if (!Number.isInteger(offset) || offset < 0) return invalid("/query/cursor", "invalid");
    const end = offset + limit;
    return {
      status: 200,
      body: {
        rows: selected.slice(offset, end),
        total: selected.length,
        next: end < selected.length ? Buffer.from(String(end)).toString("base64url") : null,
      },
    };
  };

  const tag = (row) => `"${Buffer.from(JSON.stringify(row)).toString("base64url")}"`;
  const record = (status, row) => ({ status, body: row, ...(etags ? { headers: { etag: tag(row) } } : {}) });

  const missing = (record) => required.find((name) => record?.[name] === undefined || record[name] === "");

  return {
    handle({ method, path, query, body, ifMatch }) {
      const key = decodeURIComponent(path.replace(/^\//, ""));
      if (key === "") {
        if (method === "GET") return list(query);
        if (method === "POST") {
          const absent = missing(body);
          if (absent) return invalid(`/body/${absent}`, "required", { missingProperty: absent });
          const row = { ...body, id: nextId++ };
          rows.push(row);
          return record(201, row);
        }
      }
      const index = rows.findIndex((row) => String(row.id) === key);
      if (index === -1) return bare(404, "Not Found");
      if (method === "GET") return record(200, rows[index]);
      if (etags && ifMatch !== undefined && ifMatch !== tag(rows[index]) && ["PATCH", "PUT", "DELETE"].includes(method)) {
        return { status: 412, body: { type: "about:blank", title: "Precondition Failed", status: 412, code: "ERR_CRUD_PRECONDITION_FAILED" } };
      }
      if (method === "PATCH") {
        const merged = mergePatch(rows[index], body ?? {});
        const absent = missing(merged);
        if (absent) return invalid(`/body/${absent}`, "required", { missingProperty: absent });
        rows[index] = { ...merged, id: rows[index].id };
        return record(200, rows[index]);
      }
      if (method === "PUT") {
        const absent = missing(body);
        if (absent) return invalid(`/body/${absent}`, "required", { missingProperty: absent });
        rows[index] = { ...body, id: rows[index].id };
        return record(200, rows[index]);
      }
      if (method === "DELETE") {
        rows.splice(index, 1);
        return { status: 204, body: undefined };
      }
      return bare(405, "Method Not Allowed");
    },
  };
}

export const Collection = {
  async create(resource) {
    const collection = createCollection(resource.rows, resource.required ?? [], { etags: resource.etags !== false });
    return {
      register(app, prefix) {
        const base = prefix.replace(/\/+$/, "");
        const serve = (request, reply) => {
          const url = new URL(request.url, "http://telo.invalid");
          const answer = collection.handle({
            method: request.method,
            path: url.pathname.slice(base.length),
            query: url.searchParams,
            body: request.body,
            ifMatch: request.headers["if-match"],
          });
          reply.code(answer.status);
          for (const [name, value] of Object.entries(answer.headers ?? {})) reply.header(name, value);
          if (answer.status >= 400) reply.header("content-type", "application/problem+json; charset=utf-8");
          return answer.body === undefined ? reply.send() : reply.send(answer.body);
        };
        app.route({ method: ["GET", "POST"], url: base === "" ? "/" : base, handler: serve });
        app.route({ method: ["GET", "PATCH", "PUT", "DELETE"], url: `${base}/:id`, handler: serve });
      },
    };
  },
};
