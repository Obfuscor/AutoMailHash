import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { unzipSync } from "fflate";
import { auditPublication, git, ROOT, sourcePathProblem, scanText } from "./audit-publication.mjs";

if (git(["status", "--porcelain"]).toString().trim()) throw new Error("Commit reviewed changes before preparing a release");
const report = await auditPublication();
if (!report.ok) throw new Error(`Publication audit failed: ${JSON.stringify(report.findings)}`);
await import("./build.mjs");
const { version } = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
const directory = path.join(ROOT, "artifacts", "github");
await mkdir(directory, { recursive: true });
const prefix = `AutoMailHash-${version}/`;
const source = git(["archive", "--format=zip", `--prefix=${prefix}`, "HEAD"]);
const members = unzipSync(source);
const sourceFiles = [];
for (const [name, data] of Object.entries(members)) {
  if (!name.startsWith(prefix)) throw new Error("Source archive prefix mismatch");
  if (name.endsWith("/")) continue;
  const relative = name.slice(prefix.length);
  const problem = sourcePathProblem(relative);
  if (problem || scanText(new TextDecoder().decode(data), relative).length) throw new Error(`Unsafe source member: ${relative}`);
  sourceFiles.push(relative);
}
if (JSON.stringify(sourceFiles.sort()) !== JSON.stringify(report.files)) throw new Error("Source archive differs from the audited Git file list");
const sourceName = `AutoMailHash-${version}-source.zip`;
const xpiName = `AutoMailHash-${version}.xpi`;
const xpiPath = path.join(ROOT, "artifacts", xpiName);
const xpi = await readFile(xpiPath);
const extensionFiles = unzipSync(xpi);
const expected = ["manifest.json", "background.js", "compose.js", "hash-worker.js", "popup.js", "popup.html", "popup.css", "icon.svg", "LICENSE", "THIRD_PARTY_NOTICES.md", "THIRD_PARTY_LICENSES.txt"].sort();
if (JSON.stringify(Object.keys(extensionFiles).sort()) !== JSON.stringify(expected)) throw new Error("Unexpected XPI contents");
const manifest = JSON.parse(new TextDecoder().decode(extensionFiles["manifest.json"]));
if (manifest.version !== version || JSON.stringify(manifest.permissions) !== '["compose"]') throw new Error("Unexpected production manifest");
for (const [name, data] of Object.entries(extensionFiles)) {
  if (scanText(new TextDecoder().decode(data), name).length) throw new Error(`Unsafe extension member: ${name}`);
}
await writeFile(path.join(directory, sourceName), source);
await copyFile(xpiPath, path.join(directory, xpiName));
const sums = [[sourceName, source], [xpiName, xpi]].map(([name, data]) => `${createHash("sha256").update(data).digest("hex")}  ${name}`).join("\n") + "\n";
await writeFile(path.join(directory, "SHA256SUMS.txt"), sums);
await writeFile(path.join(directory, "RELEASE_NOTES.md"), `# AutoMailHash ${version}\n\nАвтоматические контрольные суммы вложений в Thunderbird.\n\n- SHA-256, SHA-384, SHA-512, SHA-1 и MD5.\n- Отключение для текущего открытого письма.\n- Один блок после подписи, обновление вложений и проверка перед отправкой.\n- GPLv2 (GPL-2.0-only); лицензии включены в XPI.\n\nМинимальная версия в манифесте — Thunderbird 128.0; проверено на Thunderbird 161.0 под Windows.\nНастройки сбрасываются после закрытия самого письма.\n\nУстановите \`${xpiName}\` через «Дополнения и темы → Установить дополнение из файла…».\n\nСоответствующие исходники и инструкции сборки: \`${sourceName}\`.\nЦелостность файлов: \`SHA256SUMS.txt\`.\n`);
await writeFile(path.join(directory, "PUBLICATION_AUDIT.json"), JSON.stringify({
  ...report, version, commit: git(["rev-parse", "HEAD"]).toString().trim(),
  extensionFiles: expected, sourceArchiveContainsGitMetadata: false,
}, null, 2) + "\n");
console.log(`Prepared ${directory}: ${sourceFiles.length} source files, ${expected.length} XPI files; no .git or local profiles.`);
