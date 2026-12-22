import path from "node:path";

import type * as Preset from "@docusaurus/preset-classic";
import type { Config } from "@docusaurus/types";

import { generateCelReference } from "./lib/generate-cel-reference";
import { generateExamplesIndex } from "./lib/generate-examples-index";
import { generateStandardLibrary } from "./lib/generate-standard-library";
import landingSample from "./lib/landing-sample";
import { substituteVersions } from "./lib/version-map";
import remarkRepoLinks from "./plugins/remark-repo-links";
import remarkShiki from "./plugins/remark-shiki";
import remarkVersions from "./plugins/remark-versions";
import sidebars from "./sidebars";

const repoRoot = path.resolve(__dirname, "..");
generateExamplesIndex(path.join(repoRoot, "examples"), path.join(repoRoot, "examples", "INDEX.md"));
generateCelReference(path.join(repoRoot, "docs", "cel-reference.md"));
generateStandardLibrary(
  path.join(repoRoot, "modules"),
  path.join(repoRoot, "docs", "reference", "standard-library.md"),
);

function collectDocIds(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  const ids: string[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      ids.push(item);
    } else if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      if (rec.type === "doc" && typeof rec.id === "string") {
        ids.push(rec.id);
      } else if (rec.type === "category") {
        ids.push(...collectDocIds(rec.items));
      }
    }
  }
  return ids;
}

const docInclude = collectDocIds(sidebars.docs).map((id) => `${id}.md`);

// Build inputs, set by the workflow that builds the site from a release tag.
// Unset, a local build is the tree as it is on main: links into the repository
// read `main`, the site is served at `/`, and there is no banner.
//   TELO_SITE_TAG       git tag being built (`v0.85.0-rc.1`); repo links point at it.
//   TELO_SITE_BASE_URL  `/` for the final, `/next/` for the candidate; fixed at build.
//   TELO_SITE_PREVIEW   the release a `/next/` build previews (`0.85.0`); shows the banner.
const siteTag = process.env.TELO_SITE_TAG || "main";
const siteBaseUrl = process.env.TELO_SITE_BASE_URL || "/";
const sitePreview = process.env.TELO_SITE_PREVIEW;

// Mirrored in plugins/llms-txt.
const hubGuideSlugs: Record<string, string> = {
  "build-ui": "/learn/build-ui",
  "design-library": "/extend/design-library",
  "write-integration-tests": "/build/integration-tests",
};

// Analytics ships only on the build that deploys telo.run, which is the one
// place PLAUSIBLE_DOMAIN is set. Local and preview builds emit no tags at all,
// so they cannot report into the production site. The variable both gates the
// injection and supplies the site name, so there is no second place to keep in
// sync. The stub queues calls made before the deferred loader arrives.
const plausibleDomain = process.env.PLAUSIBLE_DOMAIN;
const analyticsTags: Config["headTags"] = plausibleDomain
  ? [
      {
        tagName: "script",
        // Every attribute value must be a non-empty string — Docusaurus
        // validates `headTags` more strictly than its own types admit — so a
        // boolean attribute takes its own name as its value.
        attributes: {
          defer: "defer",
          "data-domain": plausibleDomain,
          src: "https://a.codenet.pl/js/pa-SzNuYb6gkQ47Wzq-4YxOU.js",
        },
      },
      {
        tagName: "script",
        attributes: {},
        innerHTML:
          "window.plausible = window.plausible || function() { (window.plausible.q = window.plausible.q || []).push(arguments) }",
      },
    ]
  : [];

const subheadline =
  "Job queues, transactional outbox, crash recovery, request cancellation: what teams put off until something breaks is built in or a ready-made module.";

const config: Config = {
  title: "Telo",
  tagline: `The runtime for business applications built right from day one. ${subheadline}`,
  url: "https://telo.run",
  baseUrl: siteBaseUrl,
  trailingSlash: false,
  favicon: "telo.svg",
  // `../assets` holds the repo's one Telo mark, served as `/telo.svg`.
  staticDirectories: ["static", "../assets"],

  onBrokenLinks: "warn",

  headTags: analyticsTags,

  // Each manifest is version-substituted at build time, exactly as the docs are;
  // the terminal panes are real captured output and pass through untouched.
  customFields: {
    subheadline,
    landingSample: {
      cases: landingSample.cases.map((c) => ({
        ...c,
        files: c.files.map((f) => ({ ...f, body: substituteVersions(f.body) })),
      })),
    },
  },

  markdown: {
    format: "detect",
    // Inject route slugs for co-located docs at build time. Keeps
    // Docusaurus-only annotations out of the markdown files (project rule)
    // so READMEs and module docs stay clean for GitHub + IDE consumers.
    parseFrontMatter: async ({ filePath, fileContent, defaultParseFrontMatter }) => {
      const result = await defaultParseFrontMatter({ filePath, fileContent });
      if (result.frontMatter.slug !== undefined) return result;
      const normalized = filePath.replace(/\\/g, "/");

      // No module page is wired into the site: stdlib module reference lives on
      // the hub (hub.telo.run), and `docs/reference/standard-library.md` is the
      // generated index that points at it.
      if (/\/ide\/vscode\/README\.md$/.test(normalized)) {
        result.frontMatter.slug = "/build/vscode";
        return result;
      }

      const kernelMatch = normalized.match(/\/kernel\/(README|docs\/.+|specs\/.+)\.md$/);
      if (kernelMatch) {
        const rel = kernelMatch[1] === "README" ? "" : kernelMatch[1].replace(/^docs\//, "");
        result.frontMatter.slug = rel ? `/reference/kernel/${rel}` : "/reference/kernel";
        return result;
      }

      const sdkMatch = normalized.match(/\/sdk\/(README|nodejs\/README|rust\/README)\.md$/);
      if (sdkMatch) {
        const tail = sdkMatch[1];
        let rel: string;
        if (tail === "README") rel = "";
        else if (tail === "nodejs/README") rel = "nodejs";
        else rel = "rust";
        result.frontMatter.slug = rel ? `/extend/sdk/${rel}` : "/extend/sdk";
        return result;
      }

      const templatingMatch = normalized.match(/\/templating\/nodejs\/docs\/(.+)\.md$/);
      if (templatingMatch) {
        result.frontMatter.slug = `/extend/sdk/nodejs/${templatingMatch[1]}`;
        return result;
      }

      if (/\/cli\/README\.md$/.test(normalized)) {
        result.frontMatter.slug = "/learn/telo-cli";
        return result;
      }

      const docsGuideMatch = normalized.match(/\/docs\/guides\/(.+)\.md$/);
      if (docsGuideMatch) {
        result.frontMatter.slug = `/learn/${docsGuideMatch[1]}`;
        return result;
      }

      if (/\/docs\/coding-agents\.md$/.test(normalized)) {
        result.frontMatter.slug = "/build/coding-agents";
        return result;
      }

      if (/\/docs\/authoring-primer\.md$/.test(normalized)) {
        result.frontMatter.slug = "/build/authoring-primer";
        return result;
      }

      // The hub's MCP authoring guides, published as-is.
      const hubGuideMatch = normalized.match(/\/apps\/hub\/guides\/(.+)\.md$/);
      if (hubGuideMatch && hubGuideSlugs[hubGuideMatch[1]]) {
        result.frontMatter.slug = hubGuideSlugs[hubGuideMatch[1]];
        return result;
      }

      return result;
    },
    hooks: {
      onBrokenMarkdownLinks: "warn",
    },
  },

  presets: [
    [
      "classic",
      {
        docs: false,
        blog: false,
        sitemap: {
          // `changefreq` / `priority` are ignored by Google and identical on
          // every route; `lastmod` is the field crawlers actually read.
          lastmod: "date",
          changefreq: null,
          priority: null,
        },
        theme: {
          customCss: "./src/css/custom.css",
        },
      } satisfies Preset.Options,
    ],
  ],

  plugins: [
    [
      "./plugins/docs-without-glob-watch",
      {
        // Read directly from original markdown files — no copies
        path: "..",
        routeBasePath: "/",
        include: docInclude,
        sidebarPath: "./sidebars.ts",
        beforeDefaultRemarkPlugins: [[remarkRepoLinks, { rendered: docInclude, tag: siteTag }]],
        remarkPlugins: [remarkVersions, remarkShiki],
      },
    ],
    [
      "./plugins/llms-txt",
      {
        sections: [{ sidebar: sidebars.docs, docsPath: "..", urlBasePath: "" }],
      },
    ],
  ],

  themeConfig: {
    ...(sitePreview
      ? {
          announcementBar: {
            id: `preview-${sitePreview}`,
            content: `You are reading the preview of Telo ${sitePreview}. <a href="https://telo.run/">Go to the documentation of the current release</a>.`,
            isCloseable: false,
          },
        }
      : {}),
    navbar: {
      title: "Telo",
      logo: { alt: "Telo", src: "telo.svg" },
      items: [
        { to: "/learn/getting-started", label: "Learn", position: "left" },
        { to: "/build", label: "Build", position: "left" },
        { to: "/deploy", label: "Deploy", position: "left" },
        { to: "/extend/sdk", label: "Extend", position: "left" },
        { to: "/reference/kernel", label: "Reference", position: "left" },
        { to: "/examples", label: "Examples", position: "left" },
        {
          href: "https://studio.telo.run",
          label: "Studio",
          position: "right",
        },
        {
          href: "https://hub.telo.run",
          label: "Modules",
          position: "right",
        },
        {
          href: "https://github.com/telorun/telo",
          label: "GitHub",
          position: "right",
        },
      ],
    },
    footer: {
      style: "dark",
      copyright: `Copyright © ${new Date().getFullYear()} CodeNet Sp. z o.o. Runtime, CLI, editor tooling, SDK, standard library, hub and website released under the MIT License; the control plane, the agent, Studio and the authoring agent under the Sustainable Use License.`,
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
