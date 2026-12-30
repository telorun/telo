import { CelCostBudget } from "@telorun/sdk";

/** The cost units the conditions of a saved site may spend over one page, and what each link found adds. */
const PAGE_COST = 1_000_000;
const LINK_COST = 1_000;

/** What `match.when`, a page type's `links` and `links.follow` of a saved site may cost over one page, together. */
export class PageCost {
  private shared = new CelCostBudget(PAGE_COST);

  get budget(): CelCostBudget {
    return this.shared;
  }

  /** Grows the limit once the page's links are found, what is spent staying spent. */
  forLinks(count: number): void {
    const { spent } = this.shared;
    this.shared = new CelCostBudget(PAGE_COST + LINK_COST * count);
    this.shared.charge(spent);
  }
}
