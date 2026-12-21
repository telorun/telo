// Controller entry points. Each kind's `controllers:` candidate selects one of
// these by PURL fragment, so the whole module is one bundle.
export * as Crawler from "./crawler-controller.js";
export * as Site from "./site-controller.js";
export * as Visitor from "./visitor-controller.js";
export * as Scheduler from "./scheduler-controller.js";
export * as SiteRun from "./site-run-controller.js";
export * as StartRun from "./start-run-controller.js";
export * as ListRuns from "./list-runs-controller.js";
export * as GetRun from "./get-run-controller.js";
export * as ListFiles from "./list-files-controller.js";
export * as SetSiteEnabled from "./set-site-enabled-controller.js";
export * as RemoteCrawler from "./remote-crawler-controller.js";
export * as SaveSite from "./save-site-controller.js";
export * as ActivateSite from "./activate-site-controller.js";
export * as DeleteSite from "./delete-site-controller.js";
export * as GetSite from "./get-site-controller.js";
export * as ListSites from "./list-sites-controller.js";
export * as ListRevisions from "./list-revisions-controller.js";
export * as GetCatalog from "./get-catalog-controller.js";
export * as Previewer from "./previewer-controller.js";
export * as SiteProposal from "./site-proposal-controller.js";
export * as StartPreview from "./start-preview-controller.js";
export * as GetPreview from "./get-preview-controller.js";
export * as ListPreviews from "./list-previews-controller.js";
export * as StartProposal from "./start-proposal-controller.js";
export * as GetProposal from "./get-proposal-controller.js";
export * as ListProposals from "./list-proposals-controller.js";
