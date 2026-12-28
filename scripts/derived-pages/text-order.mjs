/** The order the derived pages are written in: by code unit, so no runtime's locale data moves a line. */
export const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
