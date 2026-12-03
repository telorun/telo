/** The environment a host reads its settings from, asked per read so a host whose
 *  `process.env` is guarded can hand over the real one. */
export type HostEnvironment = () => Readonly<Record<string, string | undefined>>;
