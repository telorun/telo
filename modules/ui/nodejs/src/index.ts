/**
 * The UI vocabulary's controllers: each composite kind turns its configuration
 * into the node a renderer draws. No code here runs in a browser.
 *
 * One namespace per kind; each kind's `controllers:` candidate selects one by
 * PURL fragment, so the whole module is one bundle.
 */
// The surface a dependent module's controller reaches through `@telorun/ui`:
// how a built browser entry becomes the files a page loads, so a renderer
// addresses its own entries exactly as a component's are addressed.
export { entryAssets, type AssetRef } from "./browser-entry-assets.js";
export type { AssetFile } from "./composite.js";
// What an element of any module implements — `invoke` alone, or `prepareElement`
// beside it as the fast path — and what a holder of elements prepares them with.
export type { Delivery, ElementAnswer, ElementInputs, ElementInstance, ElementPlacement, ElementRequest, PreparedElement } from "./element.js";
export { prepareElements, type PreparedElements } from "./prepared-elements.js";
// The same for a navigation entry and a holder of entries.
export type { EntryAnswer, EntryInstance, EntryPlacement, PreparedEntry } from "./navigation-entry.js";
export { prepareEntries, type PreparedEntries } from "./prepared-entries.js";
// Where a press goes, as a renderer receives it.
export { destinationAt, isDestination, type DestinationSpec } from "./destination.js";
// What follows an answer, as a renderer receives it: a destination, a toast or the closing of a surface.
export type { CloseSpec, EffectSpec, MutationPressSpec, ToastSpec, ToastTone } from "./effect.js";
// A declared read as a renderer receives it, and the bindings of its body.
export { isQuery, type BodyBinding, type QueryInstance, type QuerySpec } from "./query-controller.js";
// What pressing a region or a listing's record does, as a renderer receives it.
export type { PressSpec } from "./press.js";
export { modelShape, type Shape, type ShapeReader } from "./model-schema.js";
// An address or request target as a renderer receives it, with every default
// filled, and the one way a renderer expands it (`conformance/addresses.json`).
export { addressSpec, type AddressConfig } from "./address-spec.js";
export { AddressUnresolvedError, expandAddress, isAddress, type AddressSpec } from "./address-expansion.js";
export {
  chainOf,
  isLiteral,
  mintedChain,
  mintedValue,
  readsRoot,
  rootsRead,
  type Binding,
  type Chain,
  type Location,
  type PathBinding,
} from "./row-binding.js";
// A declared chart or mark as a `chart` node carries it, read from a slot that holds it for reading alone.
export { ChartReader, type ChartAnswer, type ChartPart, type DrawingRef, type OutlinesRef } from "./chart-declaration.js";
export { enablementRules, type EnablementConfig, type EnablementRule } from "./enablement.js";
// What a listing layout of another module is called with and answers.
export type { LayoutAnswer, LayoutCollection, LayoutInputs, LayoutProblem } from "./listing-layout.js";
// The requests a layout's read plan sends, as `conformance/listing-reads.json` pins them.
export {
  pageRequest,
  reloadRequests,
  valuesRequest,
  type CollectionRequest,
  type ListingReads,
  type ReadPosition,
  type RelatedSource,
} from "./listing-requests.js";
// What a renderer's controller hosts pages with: the pages and layouts it
// invokes per request, nodes of its own prepared and delivered the same way,
// the request headers they read, and what a pane is.
// A served document holds no `location`: the one reader takes it out and answers where each expression is written.
export { separateLocations, type ExpressionLocation, type SeparatedLocations } from "./delivered-locations.js";
export { errorNode } from "./node-judge.js";
export { headerReads, unionReads, type HeaderReads } from "./request-header-reads.js";
export { isPage, type PageDocument, type PageInputs, type PageInstance, type PageReading, type PageRequest } from "./page-controller.js";
export { isPageLayout, type PageLayoutDocument, type PageLayoutInputs, type PageLayoutInstance } from "./page-layout.js";
export { isPane, type AssetsReading, type PaneInstance } from "./pane.js";
export { asideFrame, keptState, type AsideConfig, type AsideFrame, type AsideSpec, type KeptState } from "./aside.js";
// The one reader of the application's defaults: every size chain, the page width chain, every other
// member's chain and the pass replacing what a controller left `null`.
export {
  DEFAULT_PAGE_WIDTH,
  DEFAULT_SIZE,
  ELEMENT_DEFAULTS,
  SIZED_ELEMENTS,
  fallbackSurface,
  resolved as resolvedDocument,
  resolvedMember,
  resolvedPageWidth,
  resolvedSize,
  type ApplicationDefaults,
  type PageWidth,
  type SizeStep,
  type SizedElement,
} from "./application-defaults.js";
// A page path's variables, and the key two paths routing the same addresses share.
export { pagePathVariables, pageRouteKey } from "./page-path.js";
// What a navigation pane of any module draws its tree with: prepared once,
// every default filled and every glyph's file in `assets`, then delivered per
// request; the runtime twins of the navigation rules are raised here.
export {
  drawnNavigation,
  isRouter,
  navigationFor,
  offeredNavigation,
  preparedNavigation,
  type MenuOffer,
  type NavigationConfig,
  type NavigationEntrySpec,
  type NavigationOffer,
  type NavigationPlacementSpec,
  type PreparedNavigation,
  type RouterInstance,
} from "./navigation.js";
// What a router answers, and the one reader replacing a link's declaration with the address an application serves it at.
export type { RouterAnswer } from "./page-router.js";
export { addressedLinks, linkedByName, type LinkTarget } from "./link-handles.js";
// A page or router's `<Module>.<name>`, told by whoever holds the reference and read by whoever serves it.
export { heldName, nameHeld } from "./declared-names.js";
// What an address answering nodes writes its own addresses under.
export { MOUNT_PATH_HEADER, appRelativePath } from "./fragment-mount.js";
export { iconAsset, isIcon, type IconFile } from "./icon.js";
// What counts as an icon file, read from its bytes: one reader for every place an icon is served.
export { iconFormat, servedIconFormat, type IconFormat } from "./icon-format.js";
// How a renderer's controller sends the texts of what `ui` provides: each text
// of a `Ui.SpecNode` found by following its schema and translated; a keyed text
// is looked up in its set.
export { SpecTranslator, type SpecSchemas } from "./spec-translation.js";
// The date-range arithmetic a renderer holds its own to (`conformance/date-ranges.json`), and
// the presets and range entry as a renderer receives them.
export {
  dayIn,
  dayStartInstant,
  finerThanDay,
  heldAsInstants,
  instantAtWall,
  isDay,
  nextDay,
  periodEnd,
  periodStart,
  presetOpenEnded,
  presetInstants,
  presetRange,
  presetSpan,
  presetUnavailable,
  rangeEmpty,
  rangeLongerThan,
  readHeldRange,
  readKeptRange,
  resolveBound,
  stepRange,
  weekNumber,
  wholeWeekNumber,
  writeHeldRange,
  type Bound,
  type DateRangePreset,
  type Day,
  type DayRange,
  type HeldRange,
  type InstantRange,
  type Period,
  type PeriodBound,
  type PresetUnavailable,
  type RangeLength,
  type RangeMoment,
  type RequiredEnds,
  type WeekStart,
  wallReading,
} from "./date-ranges.js";
export {
  dateRangeEntryProblems,
  dateRangeEntrySpec,
  isDateRangePresets,
  rangeSurface,
  type DateRangeEntryConfig,
  type DateRangeEntryProblem,
  type DateRangeEntrySpec,
  type DateRangePresetSpec,
  type DateRangePresetsSpec,
  type PresetBoundSpec,
} from "./date-range-presets.js";
// What a filter kind of any module answers, and the parameters a bar's held
// values send — relative values and ranges resolved in the delivered zone
// (`conformance/listing-reads.json`, `bars`).
export { isFilter, type DateRangeFilterSpec, type FilterAnswer, type FilterInstance, type FilterSend, type KindFilterSpec } from "./filter-kind.js";
export {
  appliedRange,
  barFilterKey,
  barParams,
  rangeParams,
  type BarField,
  type BarHolding,
  type DateRangeBarField,
  type ReadMoment,
  type ValueBarField,
} from "./filter-params.js";
export {
  readRelative,
  relativeFormat,
  resolveRelative,
  spellRelative,
  type RelativeFormat,
  type RelativeUnit,
  type RelativeValue,
} from "./relative-values.js";
export { type KeyedText } from "./spec-texts.js";
// The closed design token names, for whatever reads a token set by name: a
// renderer spelling them in CSS, a check that a theme gives each a value.
export { DESIGN_TOKENS, type DesignTokenName } from "./design-tokens-controller.js";

// Both spans of a grid cell, defaults filled: one reader for whatever writes a `grid` node.
export { gridSpans, type GridCellSpans } from "./grid-spans.js";

export { BarController, BoxController, CardController, CollapsibleController, ColumnsController, GridController, PlacementController, StackController, TabsController } from "./layout-elements.js";
export {
  BadgeController,
  CommandButtonController,
  ImageController,
  LinkController,
  MenuController,
  SvgController,
  TextController,
  TimeController,
  ValueController,
} from "./content-elements.js";
export { ButtonController, MarkdownController } from "./action-elements.js";
export { ListController } from "./list-element.js";
export { QueryViewController } from "./query-view.js";
export * as ViewController from "./view-controller.js";
export * as PageController from "./page-controller.js";
export * as PageLayoutController from "./page-layout.js";
export * as PageRouterController from "./page-router.js";
export { NavbarController, NavigationColumnController } from "./navigation-panes.js";
export { NavigationGroupController, NavigationLinkController, NavigationMenuController, NavigationPageController } from "./navigation-entries.js";
export * as QueryController from "./query-controller.js";
export * as CollectionEndpointController from "./collection-endpoint.js";
export * as CollectionSourceController from "./collection-source.js";
export * as ConversationSourceController from "./conversation-source.js";
export * as ChatController from "./chat-controller.js";
export * as SplitViewController from "./split-view-controller.js";
export * as ChartController from "./chart-controller.js";
export { IconButtonController, TextButtonController } from "./button-display.js";
export * as ListingController from "./listing-controller.js";
export * as TableLayoutController from "./table-layout.js";
export { ComponentColumnController, FieldColumnController, ValueColumnController } from "./table-columns.js";
export {
  BoardLayoutController,
  CalendarLayoutController,
  CardLayoutController,
  ComponentLayoutController,
  ListLayoutController,
  TimelineLayoutController,
  TreeLayoutController,
} from "./listing-layouts.js";
export * as FormController from "./form-controller.js";
export * as MutationController from "./mutation-controller.js";
export * as PromptController from "./prompt-controller.js";
export * as ObjectFieldController from "./object-field-controller.js";
export * as RepeaterFieldController from "./repeater-field-controller.js";
export * as UnionFieldController from "./union-field-controller.js";
export * as FiltersController from "./filters-controller.js";
export * as ComponentController from "./component-controller.js";
export * as ComponentExportController from "./component-export-controller.js";
export * as DesignTokensController from "./design-tokens-controller.js";
export { CollectionOptionsController, EndpointOptionsController } from "./option-source.js";
export { DateRangePresetsController } from "./date-range-presets.js";
export { DateRangeFilterController } from "./filter-kind.js";
export {
  ChoiceFieldController,
  DateRangeFieldController,
  FileFieldController,
  InputFieldController,
  KeyValueFieldController,
  ParsedTextFieldController,
  PickerFieldController,
} from "./field-controllers.js";
export { NavigateController, OpenPageController } from "./destination.js";
export { CloseController, ToastController } from "./toast-controller.js";
export {
  DialogController,
  DrawerController,
  InlineSurfaceController,
  PanelController,
  PopoverController,
} from "./surface-controllers.js";
export {
  AbovePlacementController,
  AsidePlacementController,
  CollapsiblePlacementController,
  OverlayPlacementController,
  SearchBoxPlacementController,
} from "./filter-placement.js";
export { LocalStoreController, SessionStoreController } from "./state-store.js";
export { HeaderNavigationController, OverlayNavigationController, TabBarNavigationController } from "./navigation.js";
export { FileIconController } from "./icon.js";
