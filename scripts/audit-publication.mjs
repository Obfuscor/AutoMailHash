import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../", import.meta.url));
const rootFiles = new Set([
  ".gitattributes", ".gitignore", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md",
  "PRIVACY.md", "CHANGELOG.md", "CONTRIBUTING.md", "package.json",
  "pnpm-lock.yaml", "pnpm-workspace.yaml",
]);
const sourceDirectories = /^(?:src|scripts|test|docs|\.github)\//;
const forbiddenDirectory = /(?:^|\/)(?:\.git|node_modules|\.tmp|dist|artifacts|coverage|profiles|secrets|\.codex|\.vscode|\.idea)(?:\/|$)/i;
const forbiddenFile = /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.pnpmrc|credentials[^/]*|prefs\.js|user\.js|logins\.json|key4\.db)$/i;
const forbiddenExtension = /\.(?:eml|mbox|msf|sqlite(?:-\w+)?|db|pem|key|p12|pfx|xpi|zip|7z|log|bak|tmp|png|jpe?g|pdf|docx?)$/i;

export function sourcePathProblem(name) {
  if (!name || name.includes("\\") || /[\x00-\x1f]/.test(name) || name.startsWith("/") || name.split("/").includes("..")) return "Unsafe archive path";
  if (forbiddenDirectory.test(name) || forbiddenFile.test(name) || forbiddenExtension.test(name)) return "Local, generated or private file";
  if (!rootFiles.has(name) && !sourceDirectories.test(name)) return "Outside the publication allowlist";
  return null;
}

const rules = [
  ["private-key", /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g],
  ["github-token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g],
  ["api-token", /\bsk-[A-Za-z0-9_-]{24,}\b/g],
  ["aws-access-key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["slack-token", /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g],
  ["credential-in-url", /https?:\/\/[^\s/:@]+:[^\s/@]+@/g],
  ["secret-assignment", /\b(?:api_?key|secret_?key|access_?token|client_?secret|password)\s*[:=]\s*["'][^"'\r\n]{8,}["']/gi],
  ["personal-path", /(?:[A-Z]:[\\/]+(?:Users[\\/]+[^\\/\s"']+|(?:[^\\/\s"']+[\\/]+)*(?:Documents|Desktop|AppData))[\\/]|\/(?:home|Users)\/[^/\s]+\/)/gi],
];

export function scanText(content, file = "") {
  const findings = [];
  for (const [rule, expression] of rules) {
    expression.lastIndex = 0;
    for (const match of content.matchAll(expression)) {
      findings.push({ rule, line: content.slice(0, match.index).split("\n").length });
    }
  }
  // Upstream license notices may legitimately contain their authors' public contacts.
  if (file !== "LICENSE" && file !== "THIRD_PARTY_LICENSES.txt") {
    for (const match of content.matchAll(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi)) {
      if (!/\.(?:invalid|local)$/i.test(match[0]) && !/@(?:[\w.-]+\.)?noreply\.github\.com$/i.test(match[0])) {
        findings.push({ rule: "personal-email", line: content.slice(0, match.index).split("\n").length });
      }
    }
  }
  return findings;
}

export function git(args, options = {}) {
  return execFileSync("git", args, { cwd: ROOT, maxBuffer: 64 * 1024 * 1024, ...options });
}

export async function auditPublication({ history = true } = {}) {
  const files = git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).toString().split("\0").filter(Boolean);
  const findings = [];
  for (const file of files) {
    const problem = sourcePathProblem(file);
    if (problem) findings.push({ file, rule: problem });
    try {
      for (const finding of scanText(await readFile(path.join(ROOT, file), "utf8"), file)) findings.push({ file, ...finding });
    } catch (error) { findings.push({ file, rule: `Cannot inspect file: ${error.code}` }); }
  }
  let blobs = 0;
  let commits = 0;
  let nonNoreplyEmails = 0;
  if (history) {
    const objects = git(["rev-list", "--all", "--objects"]).toString().trim().split("\n").filter(Boolean).map(line => {
      const separator = line.indexOf(" ");
      return separator < 0 ? { oid: line, file: "" } : { oid: line.slice(0, separator), file: line.slice(separator + 1) };
    });
    const data = git(["cat-file", "--batch"], { input: objects.map(item => item.oid).join("\n") + "\n" });
    let offset = 0;
    for (const object of objects) {
      const end = data.indexOf(10, offset);
      const [, type, sizeText] = data.subarray(offset, end).toString().split(" ");
      const size = Number(sizeText);
      if (!Number.isSafeInteger(size) || size < 0) throw new Error("Cannot inspect Git object");
      const content = data.subarray(end + 1, end + 1 + size).toString("utf8");
      offset = end + 1 + size + 1;
      if (type === "blob") {
        blobs++;
        const label = `${object.file}@${object.oid.slice(0, 12)}`;
        const problem = sourcePathProblem(object.file);
        if (problem) findings.push({ file: label, rule: problem });
        for (const finding of scanText(content, object.file)) findings.push({ file: label, ...finding });
      } else if (type === "commit") {
        commits++;
        const message = content.slice(content.indexOf("\n\n") + 2);
        for (const finding of scanText(message)) findings.push({ file: `commit-message@${object.oid.slice(0, 12)}`, ...finding });
      }
    }
    const emails = new Set(git(["log", "--all", "--format=%ae%n%ce"]).toString().split("\n").filter(Boolean));
    nonNoreplyEmails = [...emails].filter(email => !/@(?:[\w.-]+\.)?noreply\.github\.com$/i.test(email)).length;
  }
  return {
    ok: findings.length === 0,
    files: [...new Set(files)].sort(),
    history: { commits, blobs, nonNoreplyEmails },
    findings,
    note: "Source archives omit .git and commit identities. A push of the existing repository preserves historical author metadata. Pattern-based inspection cannot prove absence of all private data.",
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await auditPublication();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
