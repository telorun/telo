/**
 * Reads GeoJSON into outlines ready to be projected. A ring there is written by its surroundings:
 * the inside is on one side of it, which on a globe has to be known, so every ring is turned to
 * hold the smaller part. Edges follow the straight line between two positions as GeoJSON means
 * them, not the shortest way over the globe, by positions added along the long ones.
 */

import { geoArea } from "d3-geo";

/** Longitude and latitude, in degrees. */
export type Position = readonly [longitude: number, latitude: number];

export interface GeographicOutline {
  readonly key: string;
  /** Polygons, each an outer ring and its holes. */
  readonly polygons: readonly (readonly (readonly Position[])[])[];
  /** Cut along the antimeridian as GeoJSON asks, so that part of its edge is no border. */
  readonly cut: boolean;
}

/** Outlines by the key naming each. */
export type GeographicOutlines = ReadonlyMap<string, GeographicOutline>;

/** Why a text holds no outlines. */
export class OutlinesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutlinesError";
  }
}

/** The longest edge drawn as one line, in degrees. */
const LONGEST = 2.5;

type Members = Record<string, unknown>;

const isObject = (value: unknown): value is Members => typeof value === "object" && value !== null && !Array.isArray(value);

const shown = (value: unknown): string => (JSON.stringify(value) ?? String(value)).slice(0, 80);

export const onAntimeridian = ([longitude]: Position): boolean => Math.abs(Math.abs(longitude) - 180) < 1e-9;

function readPosition(value: unknown, at: string): Position {
  if (!Array.isArray(value) || value.length < 2 || !value.slice(0, 2).every((part) => typeof part === "number" && Number.isFinite(part))) {
    throw new OutlinesError(`${at}: ${shown(value)} is no position, a longitude and a latitude`);
  }
  const [longitude, latitude] = value as [number, number];
  if (Math.abs(longitude) > 360 || Math.abs(latitude) > 90) {
    throw new OutlinesError(`${at}: ${shown(value)} is not in degrees; GeoJSON holds longitudes and latitudes, not a projection's metres`);
  }
  return [longitude, latitude];
}

function withoutLongEdges(ring: readonly Position[]): Position[] {
  const all: Position[] = [];
  for (let at = 1; at < ring.length; at++) {
    const [from, to] = [ring[at - 1]!, ring[at]!];
    // The short way round, over the antimeridian where that is it.
    let across = to[0] - from[0];
    if (across > 180) across -= 360;
    else if (across < -180) across += 360;
    const up = to[1] - from[1];
    const parts = Math.max(1, Math.ceil(Math.max(Math.abs(across), Math.abs(up)) / LONGEST));
    for (let part = 0; part < parts; part++) all.push(part === 0 ? from : [from[0] + (across * part) / parts, from[1] + (up * part) / parts]);
  }
  all.push(ring.at(-1)!);
  return all;
}

function readPolygon(value: unknown, at: string): Position[][] {
  if (!Array.isArray(value) || value.length === 0) throw new OutlinesError(`${at}: a polygon is a list of rings`);
  return value.map((ring: unknown, index) => {
    const where = `${at}/${index}`;
    if (!Array.isArray(ring)) throw new OutlinesError(`${where}: a ring is a list of positions`);
    const positions = ring.map((position, step) => readPosition(position, `${where}/${step}`));
    const [first, last] = [positions[0], positions.at(-1)];
    if (first === undefined || last === undefined || positions.length < 4 || first[0] !== last[0] || first[1] !== last[1]) {
      throw new OutlinesError(`${where}: a ring has four positions or more and ends where it began`);
    }
    const closed = withoutLongEdges(positions);
    // The outer ring holds less than half the globe to its right, a hole has it to its left.
    const small = geoArea({ type: "Polygon", coordinates: [closed as [number, number][]] }) <= 2 * Math.PI;
    return small === (index === 0) ? closed : closed.reverse();
  });
}

function readGeometry(value: unknown, at: string): Position[][][] {
  // A feature may have no place at all.
  if (value === null) return [];
  if (!isObject(value)) throw new OutlinesError(`${at}: ${shown(value)} is no geometry`);
  const { type, coordinates, geometries } = value;
  if (type === "Polygon") return [readPolygon(coordinates, `${at}/coordinates`)];
  if (type === "MultiPolygon" && Array.isArray(coordinates)) return coordinates.map((polygon, index) => readPolygon(polygon, `${at}/coordinates/${index}`));
  if (type === "GeometryCollection" && Array.isArray(geometries)) return geometries.flatMap((geometry, index) => readGeometry(geometry, `${at}/geometries/${index}`));
  throw new OutlinesError(`${at}: an outline is a Polygon or a MultiPolygon, not ${shown(type)}`);
}

/** Reads a feature collection; features under one key are one outline. Throws an `OutlinesError` naming the place that does not fit. */
export function readOutlines(text: string, key: string): GeographicOutlines {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error) {
    throw new OutlinesError(`the text is no JSON: ${(error as Error).message}`);
  }
  if (!isObject(document) || document.type !== "FeatureCollection" || !Array.isArray(document.features)) {
    throw new OutlinesError("the text is no GeoJSON feature collection");
  }
  const outlines = new Map<string, GeographicOutline>();
  document.features.forEach((feature: unknown, index) => {
    const at = `/features/${index}`;
    if (!isObject(feature) || feature.type !== "Feature") throw new OutlinesError(`${at}: ${shown(feature)} is no feature`);
    const name = isObject(feature.properties) && Object.hasOwn(feature.properties, key) ? feature.properties[key] : undefined;
    if ((typeof name !== "string" || name === "") && typeof name !== "number") {
      throw new OutlinesError(`${at}/properties: ${name === undefined ? `there is no \`${key}\`` : `\`${key}\` is ${shown(name)}`}, and an outline is named by it`);
    }
    const id = String(name);
    const polygons = readGeometry(feature.geometry ?? null, `${at}/geometry`);
    const cut = polygons.some((polygon) => polygon.some((ring) => ring.some((position, step) => step > 0 && onAntimeridian(position) && onAntimeridian(ring[step - 1]!))));
    const before = outlines.get(id);
    outlines.set(id, { key: id, polygons: [...(before?.polygons ?? []), ...polygons], cut: cut || before?.cut === true });
  });
  return outlines;
}
