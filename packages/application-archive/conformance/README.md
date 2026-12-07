# Application archive vectors

`vectors.json` is written by `generate-vectors.mjs` (`node generate-vectors.mjs`), which has its own tar writer and listing digest and imports nothing of the package. A change to the format regenerates the file and shows in review.

- `valid`: `{ name, links, index, files, digest, archive }`. `archive` is the base64 of the tar.gz. An implementation must (1) unpack it with `expectedDigest: digest`, reaching the sink with exactly `files` (a file with `link` is a link; `text` or `base64` is the content; `executable` the owner bit), and (2) pack `files` and `index` (with `links` selecting the tree profile) to the same digest and to the same tar bytes as the gunzipped `archive`.
- `unpackRefusals`: `{ name, links, expectedDigest, bounds?, archive, expect: { code, reason } }`. Unpacking must refuse with that `code` and `reason`, the sink never committed. `bounds` replaces the profile's numbers so a hostile input stays small.
- `buildRefusals`: `{ name, links, index, files, bounds?, expect }`. Packing must refuse the same way before writing anything.

- `source`: the same three sets for a source archive — `valid` (`{ name, index, files, digest, archive }`, `index` the source index), `unpackRefusals` and `buildRefusals`, without `links`. A twin that builds no source archive runs `valid` and `unpackRefusals` as a reader.

The `reason` words are part of the contract; a twin uses the same ones.
