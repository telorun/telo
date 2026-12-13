/** Resolves once the browser has painted the frame now pending, so work started
 *  after it cannot hold back what a gesture just drew. A page that paints no
 *  frame (a hidden tab) resolves after `fallbackMs` instead. */
export function afterNextPaint(fallbackMs = 100): Promise<void> {
  return new Promise((resolve) => {
    const fallback = setTimeout(resolve, fallbackMs);
    requestAnimationFrame(() =>
      setTimeout(() => {
        clearTimeout(fallback);
        resolve();
      }, 0),
    );
  });
}
