import { test } from "node:test";
import assert from "node:assert/strict";
import { sourcePathProblem, scanText } from "../scripts/audit-publication.mjs";

test("publication excludes local mail, profiles, credentials and generated files even below source folders", () => {
  for (const file of [".git/config", "node_modules/lib/index.js", ".tmp/profile/prefs.js", "artifacts/release.zip", "src/.env", "test/user.js", "docs/message.eml", "scripts/private.key", "src/credentials.json", "README.md\nother", "../README.md"]) {
    assert.ok(sourcePathProblem(file), `Allowed private path: ${file}`);
  }
  for (const file of ["LICENSE", "README.md", "src/background.js", "scripts/build.mjs", "test/hash.test.js", ".github/workflows/ci.yml"]) assert.equal(sourcePathProblem(file), null);
});

test("publication detects token formats and reports only rule and line, not the secret", () => {
  const synthetic = "gh" + "p_" + "A".repeat(36);
  const result = scanText("first line\n" + synthetic);
  assert.deepEqual(result, [{ rule: "github-token", line: 2 }]);
  assert.ok(!JSON.stringify(result).includes(synthetic));
});

test("publication detects private contacts, home paths, credential URLs and secret assignments", () => {
  const samples = [
    "person" + "@private-domain.example", "C:" + "\\Users\\someone\\file.txt",
    "https:" + "//user:password" + "@server.example/path", "api" + "_key = \"" + "A".repeat(32) + "\"",
    "-----BEGIN " + "PRIVATE KEY-----",
  ];
  for (const sample of samples) assert.ok(scanText(sample).length, "Sensitive sample missed");
});

test("publication allows synthetic test addresses and generic application installation paths", () => {
  assert.deepEqual(scanText("automailhash@example.invalid\nautomailhash@automailhash.local\nC:\\Program Files\\Mozilla Thunderbird\\thunderbird.exe"), []);
});
