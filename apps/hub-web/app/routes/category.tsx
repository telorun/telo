import { data, redirect, type ShouldRevalidateFunctionArgs } from "react-router";

import type { Route } from "./+types/category";
import { Catalog } from "@/Catalog";
import { catalogPath } from "@/catalog-filters";
import { readCatalogSeed } from "@/catalog-seed.server";
import { hubContext } from "@/hub-context.server";
import { unavailableResponse } from "@/hub-reader.server";
import { findUnderPurpose } from "@/listing-purpose.server";
import {
  catalogueHead,
  categoryDescription,
  categoryTitle,
  SEARCH_RESULTS_ROBOTS,
  statusTitle,
} from "@/module-head";
import { errorStatus, StatusPage } from "@/StatusPage";

/** One category's page. The hub's answer decides whether it exists: a slug no
 *  module declares is a 404, never an empty 200 a crawler would index. Unlike
 *  the home page this one has nothing to show without the hub, so a hub that
 *  does not answer is a 503.
 *
 *  A category the default listing lacks — only examples or starters declare it,
 *  or only the modules of the `?purpose=` asked for — exists under that filter
 *  alone: the browser reads its listing, and the page is not one to index.
 *
 *  A category has ONE address: the slug exactly as the hub's facet lists it.
 *  The hub itself is lenient — it reads `Storage` as `storage` — so without the
 *  exact match every spelling would be a second page with the same content. */
export async function loader({ request, params, context }: Route.LoaderArgs) {
  const slug = params.slug;
  const url = new URL(request.url);
  if (url.pathname !== catalogPath(slug)) throw redirect(`${catalogPath(slug)}${url.search}`, 301);
  const hub = context.get(hubContext).hub;
  const { seed, absent } = await readCatalogSeed(hub, { category: slug, publisher: "" });
  if (!absent && (!seed.page || !seed.facets)) throw new Response(null, { status: 503 });
  const facet = absent ? undefined : seed.facets?.find((f) => f.category === slug);
  if (facet) return { slug, label: facet.label || slug, seed, filteredOnly: false };
  const under = await findUnderPurpose(
    url,
    async (purpose) => {
      const read = await hub.readCategories(purpose);
      if (read.kind === "unavailable") throw unavailableResponse(read, `listing ${purpose} categories`);
      return read.categories;
    },
    (f) => f.category === slug,
  );
  return {
    slug,
    label: under.facet.label || slug,
    seed: { ...seed, facets: under.facets, facetsPurpose: under.purpose, page: null },
    filteredOnly: true,
  };
}

/** Re-read when the category changes, never for a change of query string. */
export function shouldRevalidate({ currentParams, nextParams }: ShouldRevalidateFunctionArgs) {
  return currentParams.slug !== nextParams.slug;
}

export function headers(): HeadersInit {
  return { "Cache-Control": "public, max-age=60, stale-if-error=86400" };
}

export const meta: Route.MetaFunction = ({ loaderData, matches, error, location }) => {
  if (error || !loaderData) return [{ title: statusTitle(errorStatus(error)) }];
  const { siteOrigin } = matches[0].loaderData;
  const path = catalogPath(loaderData.slug);
  const title = categoryTitle(loaderData.label);
  const description = categoryDescription(loaderData.label, loaderData.seed.page?.total ?? 0);
  if (loaderData.filteredOnly) return [{ title }, SEARCH_RESULTS_ROBOTS];
  return catalogueHead(siteOrigin, path, title, description, location.search);
};

export default function Category({ loaderData }: Route.ComponentProps) {
  // Keyed by slug: another category is another listing, not this one updated.
  return (
    <Catalog key={loaderData.slug} category={loaderData.slug} publisher="" seed={loaderData.seed} />
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <StatusPage status={errorStatus(error)} />;
}
