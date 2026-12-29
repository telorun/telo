import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { isDashboardCatalog, LiveCatalog, type CatalogResource } from "./dashboard-catalog.js";
import { declares } from "./declared-parts.js";
import { getDashboard, listDashboards, listVersions } from "./reading-operations.js";
import { renderDashboard } from "./rendering-operation.js";
import { removeDashboard, restoreVersion, saveDashboard } from "./saving-operations.js";

// Controllers, one object per kind.
export const Dashboard = declares("Dashboard");
export const ChartPanel = declares("ChartPanel");
export const TextPanel = declares("TextPanel");
export const CompositePanel = declares("CompositePanel");
export const SectionPanel = declares("SectionPanel");
export const TabsPanel = declares("TabsPanel");
export const RepeatPanel = declares("RepeatPanel");
export const DateRangeControl = declares("DateRangeControl");
export const ChoiceControl = declares("ChoiceControl");
export const TextControl = declares("TextControl");
export const NumberControl = declares("NumberControl");
export const ToggleControl = declares("ToggleControl");

export const Catalog = {
  create: async (resource: CatalogResource, ctx: ResourceContext): Promise<ResourceInstance> => new LiveCatalog(resource, ctx),
};

/** The controller of an operation on the catalog its `catalog` names. */
function operation<Inputs>(run: (catalog: LiveCatalog, inputs: Inputs, invokeCtx: InvokeContext | undefined, ctx: ResourceContext) => Promise<unknown>) {
  return {
    create: async (resource: { kind: string; metadata: { name: string }; catalog: unknown }, ctx: ResourceContext): Promise<ResourceInstance> => {
      const catalog = ctx.resolveRef(
        resource.catalog,
        (value): value is LiveCatalog => isDashboardCatalog(value),
        () => `${resource.kind} "${resource.metadata.name}": 'catalog'`,
        "Dashboards.Catalog",
      );
      return { invoke: (inputs, invokeCtx) => run(catalog, inputs as Inputs, invokeCtx, ctx) };
    },
  };
}

export const SaveDashboard = operation(saveDashboard);
export const RemoveDashboard = operation(removeDashboard);
export const RestoreVersion = operation(restoreVersion);
export const ListDashboards = operation(listDashboards);
export const GetDashboard = operation(getDashboard);
export const ListVersions = operation(listVersions);
export const RenderDashboard = operation(renderDashboard);

// The one entry a dashboard is read through, for whatever draws or serves one; docs/reading-a-dashboard.md.
export { isDashboardCatalog } from "./dashboard-catalog.js";
export type { DashboardCatalog } from "./dashboard-catalog.js";
export type { Palette, PaletteDataset, PaletteDrawing, PaletteEntry, PaletteField, PaletteKind } from "./catalog-palette.js";
export type { OpenDashboard, ReadRequest } from "./open-dashboard.js";
export type { AnsweredRows, DashboardReading, DrawnRoot, PanelRows, PanelInstance, PanelText, RepeatedValues, RepeatValues } from "./dashboard-reading.js";
export { partFailure, type FailedPart } from "./part-failure.js";
export { DrawingBudget } from "./drawing-budget.js";
export type { ChoiceRequest, Choices } from "./choice-values.js";
export type { PageChart, PageRowShape } from "./page-panels.js";
export type { EnclosingRepeat, PanelKind, PanelPlace } from "./dashboard-outline.js";
export { nullableParameterSchema, type PageControl, type ParameterSchema, type ParameterValue } from "./parameter-values.js";
export { drawDashboard, type DrawingOptions, type DrawnDashboard, type DrawnPanel } from "./drawn-dashboard.js";
export { GRID_COLUMNS, gridRows, type PlacedCell } from "./grid-layout.js";
export type { Principal } from "./dashboard-actor.js";
export type { Issue } from "./dashboard-refusals.js";
export type { FailingPanel } from "./caller-issues.js";

export { versionInput } from "./version-number.js";

// The name a document gives its dashboard, for whoever creates one from the text alone.
export { documentName } from "./document-name.js";

// What a store implements; docs/store-contract.md.
export { isDashboardStore } from "./store-contract.js";
export type {
  Actor,
  DashboardStore,
  ReadDashboardOutcome,
  RemoveDashboardOutcome,
  RemoveDashboardRequest,
  SaveVersionOutcome,
  SaveVersionRequest,
  StoredDashboard,
  StoredVersion,
} from "./store-contract.js";
