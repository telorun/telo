export interface Track {
  id: string;
  title: string;
  description: string;
  examples: string[];
}
export interface Catalog {
  tracks: Track[];
}
export function catalogShapeProblems(catalog: unknown): string[];
export function catalogProblems(args: { catalog: Catalog; directories: readonly string[] }): string[];
export function catalogOrder(catalog: Catalog): string[];
