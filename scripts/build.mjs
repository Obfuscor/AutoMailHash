import { build } from "esbuild";
import { zipSync } from "fflate";
import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = path.join(root, "dist");
const artifacts = path.join(root, "artifacts");
await mkdir(dist, { recursive: true });
await mkdir(artifacts, { recursive: true });
await build({
  absWorkingDir: root,
  entryPoints: ["src/background.js", "src/compose.js", "src/hash-worker.js", "src/popup.js"],
  outdir: dist, bundle: true, format: "iife", target: "firefox128", legalComments: "eof",
});
for (const file of ["manifest.json", "popup.html", "popup.css", "icon.svg"]) {
  await copyFile(path.join(root, "src", file), path.join(dist, file));
}
await copyFile(path.join(root, "LICENSE"), path.join(dist, "LICENSE"));
await copyFile(path.join(root, "THIRD_PARTY_NOTICES.md"), path.join(dist, "THIRD_PARTY_NOTICES.md"));
await writeFile(path.join(dist, "THIRD_PARTY_LICENSES.txt"),
  "@noble/hashes\nhttps://github.com/paulmillr/noble-hashes\n\n" +
  await readFile(path.join(root, "node_modules/@noble/hashes/LICENSE"), "utf8"));
const files = {};
// Explicit allowlist prevents local files, source maps and stale build outputs entering the XPI.
for (const file of ["manifest.json", "background.js", "compose.js", "hash-worker.js", "popup.js", "popup.html", "popup.css", "icon.svg", "LICENSE", "THIRD_PARTY_NOTICES.md", "THIRD_PARTY_LICENSES.txt"]) {
  files[file] = new Uint8Array(await readFile(path.join(dist, file)));
}
const manifest = JSON.parse(await readFile(path.join(dist, "manifest.json"), "utf8"));
const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
if (pkg.version !== manifest.version) throw new Error("package.json and manifest.json versions must match");
const output = path.join(artifacts, `AutoMailHash-${manifest.version}.xpi`);
await writeFile(output, zipSync(files, { level: 9 }));
console.log(`Built ${output} (${Object.keys(files).length} files)`);
