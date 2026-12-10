import "@testing-library/jest-dom/vitest";

// jsdom implements neither; cmdk observes its list and scrolls the active item into view.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
if (typeof Element !== "undefined") Element.prototype.scrollIntoView ??= () => {};
