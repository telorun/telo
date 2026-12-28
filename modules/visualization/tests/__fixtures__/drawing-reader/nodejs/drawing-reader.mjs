/** Draws with a published function it is handed, the way a renderer in Node does: 100 high, the vertical axis from `low` to `high`. */
export const Draw = {
  create: async (resource) => ({
    async invoke({ rows, low = 0, high = 100 }) {
      const { file, export: name, abi, props } = await resource.drawing.provide();
      const module = await import(file);
      const scales = { x: (value) => value * 10, y: (value) => 100 - ((value - low) / (high - low)) * 100 };
      const drawing = { rows, scales, props: { radius: 6 }, color: "#0072b2", width: 100, height: 100, center: null };
      return { abi, export: name, settings: Object.keys(props.properties), shapes: module[name](drawing) };
    },
  }),
};

/** Reads outlines the way a page serves them: as bytes under their digest. */
export const ReadShapes = {
  create: async (resource) => ({
    async invoke() {
      const { bytes, digest, mediaType, key } = await resource.shapes.provide();
      return { digest, mediaType, key, features: JSON.parse(new TextDecoder().decode(bytes)).features.length };
    },
  }),
};
