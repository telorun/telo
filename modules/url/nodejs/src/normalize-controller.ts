import { RE2JS } from "re2js";
import {
  InvokeError,
  isUrlValue,
  readUrlText,
  type FunctionController,
  type ResourceManifest,
  writeUrlText,
  type UrlValue,
} from "@telorun/sdk";
import { normalizeHref, type NormalizePolicy } from "./normalize.js";

interface NormalizeResource extends ResourceManifest {
  removeFragment?: boolean;
  sortQuery?: boolean;
  query?: { keep?: string[]; remove?: string[] };
}

const ERR_URL_NORMALIZE_INVALID = "ERR_URL_NORMALIZE_INVALID";

function read(text: string): UrlValue {
  const reading = readUrlText(text);
  if ("value" in reading) return reading.value;
  throw new InvokeError(ERR_URL_NORMALIZE_INVALID, `Url.Normalize: the text is not a URL: ${reading.refusal}.`);
}

export const Normalize: FunctionController<NormalizeResource, { url: UrlValue | string }, UrlValue> = {
  create(resource) {
    const policy: NormalizePolicy = {
      removeFragment: resource.removeFragment ?? true,
      sortQuery: resource.sortQuery ?? true,
      ...(resource.query?.keep ? { keep: resource.query.keep.map((pattern) => RE2JS.compile(pattern)) } : {}),
      remove: (resource.query?.remove ?? []).map((pattern) => RE2JS.compile(pattern)),
    };
    return {
      call({ url }) {
        const value = isUrlValue(url) ? url : read(url);
        // The WHATWG parser lower-cases the scheme and host, drops a default
        // port and removes dot segments; the policy does the rest.
        return read(normalizeHref(new URL(writeUrlText(value)).href, policy));
      },
    };
  },
};
