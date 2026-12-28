import { data, redirect } from "react-router";

import { readFilters } from "@/catalog-filters";

/** Where a category or publisher the default listing lacks is served: under a
 *  purpose that has it. With none asked for, the address is sent to
 *  `?purpose=starter` or `?purpose=example`, whichever lists it, its other
 *  parameters kept — a module page links both without naming a purpose. With
 *  one asked for, that purpose's facet is the judge. Neither is a 404. */
export async function findUnderPurpose<T>(
  url: URL,
  readFacet: (purpose: string) => Promise<T[]>,
  isWanted: (facet: T) => boolean,
): Promise<{ purpose: string; facets: T[]; facet: T }> {
  const { purpose } = readFilters(url.searchParams);
  if (!purpose) {
    for (const hidden of ["starter", "example"]) {
      if ((await readFacet(hidden)).some(isWanted)) {
        const search = new URLSearchParams(url.search);
        search.set("purpose", hidden);
        throw redirect(`${url.pathname}?${search}`);
      }
    }
    throw data(null, { status: 404 });
  }
  const facets = await readFacet(purpose);
  const facet = facets.find(isWanted);
  if (!facet) throw data(null, { status: 404 });
  return { purpose, facets, facet };
}
