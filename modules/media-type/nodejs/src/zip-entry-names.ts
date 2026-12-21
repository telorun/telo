const LOCAL_HEADER = 0x04034b50;
const HEADER_LENGTH = 30;
/** General-purpose flag bit 3: the sizes follow the data, so the next header
 *  cannot be found from this one. */
const DATA_DESCRIPTOR = 0x0008;

/** The names of a ZIP archive's leading entries, read by walking its local file
 *  headers from the first byte, as far as `leading` holds them. */
export function zipEntryNames(leading: Uint8Array): string[] {
  const view = new DataView(leading.buffer, leading.byteOffset, leading.byteLength);
  const names: string[] = [];
  let at = 0;
  while (at + HEADER_LENGTH <= leading.byteLength && view.getUint32(at, true) === LOCAL_HEADER) {
    const nameEnd = at + HEADER_LENGTH + view.getUint16(at + 26, true);
    if (nameEnd > leading.byteLength) break;
    names.push(new TextDecoder().decode(leading.subarray(at + HEADER_LENGTH, nameEnd)));
    if (view.getUint16(at + 6, true) & DATA_DESCRIPTOR) break;
    at = nameEnd + view.getUint16(at + 28, true) + view.getUint32(at + 18, true);
  }
  return names;
}
