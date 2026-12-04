// The rule tying `examples/examples.json` to the example directories, read by the
// published index generator and by `check:examples`. Pure: no file system, so it
// carries no Node built-in into the site's build code.

/**
 * @typedef {{ id: string, title: string, description: string, examples: string[] }} Track
 * @typedef {{ tracks: Track[] }} Catalog
 */

/** The catalog's shape, or the reasons it is not one. */
export function catalogShapeProblems(catalog) {
  const problems = [];
  if (!catalog || typeof catalog !== "object" || !Array.isArray(catalog.tracks)) {
    return ["examples.json must be an object with a `tracks` list"];
  }
  catalog.tracks.forEach((track, index) => {
    const at = `tracks[${index}]`;
    for (const key of ["id", "title", "description"]) {
      if (typeof track?.[key] !== "string" || track[key] === "") {
        problems.push(`${at}.${key} must be a non-empty string`);
      }
    }
    if (!Array.isArray(track?.examples) || track.examples.some((n) => typeof n !== "string")) {
      problems.push(`${at}.examples must be a list of example directory names`);
    }
  });
  return problems;
}

/**
 * Every disagreement between the catalog and the example directories: a name
 * listed twice, a listed name with no directory, a directory nothing lists.
 * `directories` are the names under `examples/` holding a `telo.yaml`.
 * @param {{ catalog: Catalog, directories: readonly string[] }} args
 * @returns {string[]} messages, in catalog order then directory order
 */
export function catalogProblems({ catalog, directories }) {
  const problems = [];
  const present = new Set(directories);
  const seen = new Set();
  for (const track of catalog.tracks) {
    for (const name of track.examples) {
      if (seen.has(name)) {
        problems.push(`${name}: listed more than once in examples/examples.json`);
        continue;
      }
      seen.add(name);
      if (!present.has(name)) {
        problems.push(`${name}: listed in track "${track.id}" but examples/${name}/telo.yaml does not exist`);
      }
    }
  }
  for (const name of [...directories].sort()) {
    if (!seen.has(name)) problems.push(`${name}: has examples/${name}/telo.yaml but is not listed in examples/examples.json`);
  }
  return problems;
}

/** Every listed example name, in catalog reading order. */
export function catalogOrder(catalog) {
  return catalog.tracks.flatMap((track) => track.examples);
}
