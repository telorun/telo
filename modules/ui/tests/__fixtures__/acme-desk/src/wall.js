/** A listing's records as the addresses of their tiles. */
export function TileWall({ records }) {
  return records.map((record) => record.props.tiles ?? record.key);
}
