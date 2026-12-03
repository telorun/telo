import { readFileSync } from "node:fs";

export const read = (path: string): any => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
export const schema = read("deploy-protocol-schema.json");
