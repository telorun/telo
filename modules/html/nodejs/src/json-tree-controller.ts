import type { UrlValue } from "@telorun/sdk";
import type { Parsed } from "./html-node.js";
import { parsePage } from "./html-parsing.js";

interface JsonTreeInputs {
  html: string | { bytes: Uint8Array; charset?: string };
  fragment?: boolean;
  baseUrl?: UrlValue;
}

export async function create() {
  return {
    async invoke({ html, fragment, baseUrl }: JsonTreeInputs): Promise<Parsed> {
      return parsePage(html, { fragment, baseUrl });
    },
  };
}
