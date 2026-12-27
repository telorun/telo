import type { InvokeContext, ResourceContext, ResourceInstance, RuntimeResource, TextRecord } from "@telorun/sdk";
import { keptState, type KeptStateConfig } from "./aside.js";
import type { ElementAnswer, ElementInputs, ElementInstance, ElementPlacement, PreparedElement, RootSchemas } from "./element.js";
import { deliveredWhen, InvokedElement } from "./element-controller.js";
import {
  headerNavigation,
  isNavigationPlacement,
  navigationFor,
  preparedNavigation,
  type NavigationConfig,
  type PreparedNavigation,
} from "./navigation.js";
import { prepareElements } from "./prepared-elements.js";

/** A pane drawing a navigation: prepared where it is placed, its tree once, when it is initialized. */
abstract class NavigationPane<R extends RuntimeResource & { navigation: NavigationConfig }> implements ResourceInstance, ElementInstance {
  protected readonly owner: string;
  /** Set by `init()`, which every use follows. */
  protected navigation!: PreparedNavigation;
  private readonly invoked: InvokedElement;

  constructor(
    kind: string,
    protected readonly resource: R,
    protected readonly ctx: ResourceContext,
  ) {
    this.owner = `Ui.${kind} '${resource.metadata.name}'`;
    this.invoked = new InvokedElement(this.owner, ctx, (roots) => this.prepareElement({ roots, where: this.owner }));
  }

  abstract prepareElement(placement: ElementPlacement): Promise<PreparedElement>;

  async init(): Promise<void> {
    this.navigation = await preparedNavigation(this.resource.navigation, this.ctx, this.owner);
  }

  invoke(inputs: ElementInputs, context?: InvokeContext): Promise<ElementAnswer> {
    return this.invoked.invoke(inputs, context);
  }
}

type NavbarResource = RuntimeResource & {
  title?: TextRecord | null;
  start?: unknown[] | null;
  end?: unknown[] | null;
  navigation: NavigationConfig;
  placement?: unknown;
  size?: string | null;
};

/** A title and a navigation drawn by its placement, with the nodes before and
 *  after them, every one delivered per request. */
class Navbar extends NavigationPane<NavbarResource> {
  async prepareElement({ roots, where }: ElementPlacement): Promise<PreparedElement> {
    const { ctx, owner, navigation, resource } = this;
    // One bar is drawn on pages with different variables and query parameters, so its nodes read neither.
    const { params, query, ...sides }: RootSchemas = roots;
    return deliveredWhen(undefined, ctx, async () => {
      const start = await prepareElements(resource.start, { at: "/start", roots: sides, where: `${where} start` }, ctx);
      const end = await prepareElements(resource.end, { at: "/end", roots: sides, where: `${where} end` }, ctx);
      const placement =
        resource.placement == null
          ? await headerNavigation(undefined, ctx, owner)
          : await ctx.resolveRef(resource.placement, isNavigationPlacement, () => `'placement' of ${owner}`, "Ui.NavigationPlacement").provide();
      return {
        fields: {},
        holds: [navigation.entries, start, end],
        node: async (own, bindings, context) => ({
          type: "navbar",
          ...(resource.title == null ? {} : { title: resource.title }),
          start: await start.deliver(bindings, context),
          end: await end.deliver(bindings, context),
          navigation: await navigationFor(navigation, bindings.request, ctx, owner, context),
          placement,
          size: resource.size ?? null,
          fill: false,
        }),
      };
    });
  }
}

export const NavbarController = {
  async create(resource: NavbarResource, ctx: ResourceContext): Promise<ResourceInstance> {
    return new Navbar("Navbar", resource, ctx);
  },
};

type NavigationColumnResource = RuntimeResource & {
  navigation: NavigationConfig;
  state?: KeptStateConfig | null;
  size?: string | null;
};

/** A navigation drawn as a column, its open groups kept by `state`. */
class NavigationColumn extends NavigationPane<NavigationColumnResource> {
  async prepareElement(): Promise<PreparedElement> {
    const { ctx, owner, navigation, resource } = this;
    return deliveredWhen(undefined, ctx, async () => {
      const state = await keptState(resource.state, ctx, () => `'state.store' of ${owner}`);
      return {
        fields: {},
        holds: [navigation.entries],
        node: async (own, { request }, context) => ({
          type: "navigation-column",
          navigation: await navigationFor(navigation, request, ctx, owner, context),
          state,
          size: resource.size ?? null,
          fill: false,
        }),
      };
    });
  }
}

export const NavigationColumnController = {
  async create(resource: NavigationColumnResource, ctx: ResourceContext): Promise<ResourceInstance> {
    return new NavigationColumn("NavigationColumn", resource, ctx);
  },
};
