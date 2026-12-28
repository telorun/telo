/** Every kind of coordinates by the kind it is declared as. A new one is a file and a line here. */

import { cartesianCoordinates } from "./cartesian-coordinates.js";
import type { Declared } from "./chart-input.js";
import { geographicCoordinates } from "./geographic-coordinates.js";
import type { CoordinateSystem } from "./plot-space.js";
import { polarCoordinates } from "./polar-coordinates.js";

const COORDINATES: Readonly<Record<string, (declared: Declared) => CoordinateSystem>> = {
  "Visualization.PolarCoordinates": polarCoordinates,
  "Visualization.GeographicCoordinates": geographicCoordinates,
};

export function coordinateSystem(declared: Declared | undefined): CoordinateSystem {
  if (declared === undefined) return cartesianCoordinates;
  if (!Object.hasOwn(COORDINATES, declared.kind)) throw new RangeError(`the chart engine has no coordinates ${declared.kind}`);
  return COORDINATES[declared.kind]!(declared);
}
