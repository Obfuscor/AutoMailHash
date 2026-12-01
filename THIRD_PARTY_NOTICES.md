# Copyright and third-party notices

Copyright (C) 2026 AutoMailHash contributors.

AutoMailHash source code and original assets are licensed under GNU GPL version 2
only (`GPL-2.0-only`). See [LICENSE](LICENSE). This program is distributed without
any warranty, as described in that license.

## Runtime dependency

The extension bundles code from **@noble/hashes 2.4.0** by Paul Miller and other
contributors, licensed under the **MIT License**:
[noble-hashes](https://github.com/paulmillr/noble-hashes).

The full upstream MIT copyright and permission notice is preserved in
`THIRD_PARTY_LICENSES.txt` inside the built extension. It applies to that library,
and the GPL notice does not replace it.

## Development dependencies

esbuild, fflate and jsdom are used for building, packaging and testing. They are
installed separately using the lockfile. Their code is not vendored in the source
archive, and their respective upstream licenses continue to apply.

Distribute the extension together with its corresponding source archive and build
instructions. The release preparation command produces both artifacts.
