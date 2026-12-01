import { build } from "esbuild";
import { zipSync } from "fflate";
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile, readdir, copyFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import "./build.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const profile = path.join(root, ".tmp", `thunderbird-${Date.now()}`);
const extension = path.join(profile, "extension-source");
await mkdir(path.join(profile, "extensions"), { recursive: true });
await mkdir(extension, { recursive: true });
for (const file of await readdir(path.join(root, "dist"))) {
  await copyFile(path.join(root, "dist", file), path.join(extension, file));
}
let complete;
const finished = new Promise(resolve => { complete = resolve; });
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try {
    const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (result.progress) console.log(`TB: ${result.progress}`);
    else complete(result);
    res.writeHead(200).end("ok");
  } catch { res.writeHead(400).end("invalid report"); }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${server.address().port}/report`;
await build({
  absWorkingDir: root, entryPoints: ["scripts/thunderbird-harness.js"],
  outfile: path.join(extension, "background.js"), bundle: true, format: "iife", target: "firefox128",
  define: { __REPORT_URL__: JSON.stringify(url) },
});
const manifest = JSON.parse(await readFile(path.join(extension, "manifest.json"), "utf8"));
manifest.permissions.push("http://127.0.0.1/*", "compose.save", "compose.send", "messagesRead", "accountsRead");
await writeFile(path.join(extension, "manifest.json"), JSON.stringify(manifest));
const files = {};
for (const file of await readdir(extension)) files[file] = new Uint8Array(await readFile(path.join(extension, file)));
await writeFile(path.join(profile, "extensions", `${manifest.browser_specific_settings.gecko.id}.xpi`), zipSync(files));
await mkdir(path.join(profile, "Mail", "Local Folders"), { recursive: true });
const prefs = {
  "extensions.autoDisableScopes": 0,
  "extensions.enabledScopes": 15,
  "xpinstall.signatures.required": false,
  "mail.shell.checkDefaultClient": false,
  "mail.provider.enabled": false,
  "mailnews.start_page.enabled": false,
  "app.update.auto": false,
  "app.update.enabled": false,
  "datareporting.policy.dataSubmissionEnabled": false,
  "toolkit.telemetry.enabled": false,
  "mail.accountmanager.accounts": "account1,account2",
  "mail.accountmanager.defaultaccount": "account1",
  "mail.accountmanager.localfoldersserver": "server2",
  "mail.account.account1.server": "server1",
  "mail.account.account1.identities": "id1",
  "mail.account.account2.server": "server2",
  "mail.server.server1.type": "pop3",
  "mail.server.server1.hostname": "127.0.0.1",
  "mail.server.server1.userName": "automailhash-test",
  "mail.server.server1.name": "AutoMailHash isolated test",
  "mail.server.server1.check_new_mail": false,
  "mail.server.server1.login_at_startup": false,
  "mail.server.server1.port": 9,
  "mail.server.server2.type": "none",
  "mail.server.server2.hostname": "Local Folders",
  "mail.server.server2.directory": path.join(profile, "Mail", "Local Folders"),
  "mail.server.server2.userName": "nobody",
  "mail.identity.id1.useremail": "automailhash@example.invalid",
  "mail.identity.id1.fullName": "AutoMailHash Test",
  "mail.identity.id1.compose_html": true,
  "mail.identity.id1.draft_folder": "mailbox://nobody@Local%20Folders/Drafts",
  "mail.identity.id1.stationery_folder": "mailbox://nobody@Local%20Folders/Templates",
  "mail.identity.id1.fcc_folder": "mailbox://nobody@Local%20Folders/Sent",
  "mail.identity.id1.smtpServer": "smtp1",
  "mail.smtpservers": "smtp1",
  "mail.smtpserver.smtp1.hostname": "127.0.0.1",
  "mail.smtpserver.smtp1.port": 9,
};
await writeFile(path.join(profile, "user.js"), Object.entries(prefs).map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join("\n"));
const binary = process.env.THUNDERBIRD_BIN || "C:\\Program Files\\Mozilla Thunderbird\\thunderbird.exe";
const child = spawn(binary, ["-headless", "-no-remote", "-profile", profile], {
  windowsHide: true, env: { ...process.env, MOZ_HEADLESS: "1" }, stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
child.stdout.on("data", chunk => { output += chunk; });
child.stderr.on("data", chunk => { output += chunk; });
child.on("error", error => complete({ ok: false, error: error.message }));
let timeout;
try {
  const result = await Promise.race([
    finished,
    new Promise(resolve => { timeout = setTimeout(() => resolve({ ok: false, error: "Thunderbird integration timeout", output }), 90000); }),
  ]);
  await writeFile(path.join(profile, "result.json"), JSON.stringify(result, null, 2));
  await writeFile(path.join(profile, "process.log"), output);
  console.log(JSON.stringify(result, null, 2));
  console.log(`Isolated profile and logs: ${profile}`);
  if (!result.ok) process.exitCode = 1;
} finally {
  clearTimeout(timeout);
  if (child.pid && child.exitCode === null) {
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
    else child.kill();
  }
  server.close();
}
