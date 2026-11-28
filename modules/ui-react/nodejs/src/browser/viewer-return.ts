/** Run `listener` when the viewer returns to the page: it takes focus, or it is restored from the back/forward cache. */
export function onViewerReturn(listener: () => void): () => void {
  const onShow = (event: PageTransitionEvent) => event.persisted && listener();
  window.addEventListener("focus", listener);
  window.addEventListener("pageshow", onShow);
  return () => {
    window.removeEventListener("focus", listener);
    window.removeEventListener("pageshow", onShow);
  };
}
