import { main } from "../cli.js";

/**
 * The entry of the `-node` archive, for the one platform no Node single-file executable exists
 * for: the CLI exactly as the npm package starts it, bundled with what it needs beside it and run
 * by the host's Node. It declares no carrier, since the executable running it is that Node.
 */
void main(process.argv.slice(2));
