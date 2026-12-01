import { controller, startup } from "../src/background.js";
import { ALGORITHMS, TITLE, CREDIT, START, END, checksumTitle, blockStart } from "../src/model.js";

const reportUrl = __REPORT_URL__;
const abcHash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const results = [];
const tabs = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function assert(condition, message) { if (!condition) throw new Error(message); }
async function report(payload) {
  await fetch(reportUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
}
async function check(name, fn) {
  await fn();
  results.push(name);
  await report({ progress: name });
}
async function waitFor(fn, label) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await pause(100);
  }
  throw new Error(`Timeout: ${label}. States: ${JSON.stringify([...controller.tabs.keys()].map(id => [id, controller.snapshot(id)]))}`);
}
async function editorState(tabId) {
  const [state] = await messenger.tabs.executeScript(tabId, { code: `(() => ({
    html: document.body.innerHTML,
    text: document.body.textContent,
    blocks: document.querySelectorAll('[data-automailhash="v1"]').length,
    last: document.body.lastElementChild?.getAttribute('data-automailhash'),
    anchor: document.getSelection()?.anchorNode?.parentElement?.id,
    offset: document.getSelection()?.anchorOffset
  }))()` });
  return state;
}
async function main() {
  await startup;
  await report({ progress: "Extension loaded; compose scripts registered" });
  const html = await messenger.compose.beginNew({
    to: ["recipient@example.invalid"],
    body: '<p id="user-text">Текст письма</p><div class="moz-signature">С уважением, Иван</div>',
    isPlainText: false,
  });
  tabs.push(html.id);
  await waitFor(() => controller.tabs.has(html.id), "HTML editor initialized");
  await messenger.tabs.executeScript(html.id, { code: `(() => {
    const range = document.createRange(); range.setStart(document.getElementById('user-text').firstChild, 3);
    range.collapse(true); document.getSelection().removeAllRanges(); document.getSelection().addRange(range);
  })()` });
  let first;
  await check("HTML: attachment SHA-256 appears after signature and preserves cursor", async () => {
    first = await messenger.compose.addAttachment(html.id, { file: new File(["abc"], "file.txt") });
    await waitFor(async () => (await editorState(html.id)).text.includes(abcHash), "checksum rendered");
    const state = await editorState(html.id);
    assert(state.blocks === 1 && state.last === "v1", `Invalid HTML block: ${JSON.stringify(state)}`);
    assert(state.text.indexOf("С уважением") < state.text.indexOf(abcHash), "Block precedes signature");
    assert(state.anchor === "user-text" && state.offset === 3, `Cursor moved: ${JSON.stringify(state)}`);
    assert(state.text.includes(CREDIT), "Missing credit");
  });
  let second;
  await check("HTML: multiple attachments, Unicode names and safe markup", async () => {
    second = await messenger.compose.addAttachment(html.id, { file: new File(["def"], '<img onerror=x> отчёт.txt') });
    await waitFor(() => controller.snapshot(html.id).rows.length === 2, "second file hashed");
    await controller.state(html.id).render;
    const state = await editorState(html.id);
    assert(state.blocks === 1, "Duplicate block");
    assert(state.text.includes('<img onerror=x> отчёт.txt'), "Filename lost");
    assert(!state.html.includes("<img "), "Filename parsed as markup");
  });
  await check("HTML: renaming an attachment refreshes its checksum row", async () => {
    await messenger.compose.updateAttachment(html.id, first.id, { name: "renamed.txt" });
    await waitFor(async () => (await editorState(html.id)).text.includes("renamed.txt"), "renamed attachment");
  });
  await check("HTML: new text and signature stay before the automatic block", async () => {
    await messenger.tabs.executeScript(html.id, { code: `(() => {
      const p = document.createElement('p'); p.textContent = 'Дополнительная подпись'; document.body.append(p);
    })()` });
    await waitFor(async () => (await editorState(html.id)).last === "v1", "block moved to bottom");
  });
  await check("HTML: deletion removes only corresponding row", async () => {
    await messenger.compose.removeAttachment(html.id, second.id);
    await waitFor(() => controller.snapshot(html.id).total === 1, "attachment removed");
    await controller.state(html.id).render;
    const state = await editorState(html.id);
    assert(!state.text.includes("отчёт.txt") && state.text.includes(abcHash), "Incorrect row removed");
  });
  await check("HTML: pre-send validation rehashes changed attachment bytes", async () => {
    await messenger.compose.updateAttachment(html.id, first.id, { file: new File(["xyz"], "renamed.txt") });
    const result = await controller.beforeSend(html.id);
    assert(!result.cancel, `Pre-send failed: ${JSON.stringify(controller.snapshot(html.id))}`);
    const state = await editorState(html.id);
    assert(!state.text.includes(abcHash), "Stale hash after replacement");
    assert(controller.snapshot(html.id).rows.length === 1, "Missing new hash");
  });
  await check("HTML: saved and reopened draft has one current checksum block", async () => {
    const saved = await messenger.compose.saveMessage(html.id, { mode: "draft" });
    const draft = await messenger.compose.beginNew(saved.messages[0].id);
    tabs.push(draft.id);
    await waitFor(() => controller.snapshot(draft.id).rows.length === 1, "HTML draft rehashed");
    await controller.state(draft.id).render;
    const state = await editorState(draft.id);
    assert(state.blocks === 1, `Duplicate HTML draft block: ${state.html}`);
    assert(state.text.includes(controller.snapshot(html.id).rows[0].hash), "Wrong HTML draft hash");
  });
  await check("HTML: removing final attachment removes checksum block", async () => {
    await messenger.compose.removeAttachment(html.id, first.id);
    await waitFor(async () => (await editorState(html.id)).blocks === 0, "last block removed");
    assert((await editorState(html.id)).text.includes("С уважением"), "Signature deleted");
  });

  const plain = await messenger.compose.beginNew({
    to: ["recipient@example.invalid"], plainTextBody: "Обычный текст\n\nС уважением, Иван\n", isPlainText: true,
  });
  tabs.push(plain.id);
  await waitFor(() => controller.tabs.has(plain.id), "plain editor initialized");
  let plainAttachment;
  await check("Plain text: complete SHA-256, visible boundaries and signature survive serialization", async () => {
    plainAttachment = await messenger.compose.addAttachment(plain.id, { file: new File(["abc"], "file.txt") });
    await waitFor(async () => (await editorState(plain.id)).text.includes(abcHash), "plain checksum rendered");
    const details = await messenger.compose.getComposeDetails(plain.id);
    assert(details.isPlainText, "Compose format changed");
    assert(details.plainTextBody.includes(`[${abcHash}] - file.txt`), `Checksum split or lost: ${details.plainTextBody}`);
    assert(details.plainTextBody.includes(START) && details.plainTextBody.includes(END), "Plain markers lost");
    assert(details.plainTextBody.indexOf("С уважением") < details.plainTextBody.indexOf(START), "Plain block precedes signature");
  });
  await check("Plain text: pre-send validation succeeds", async () => {
    const result = await controller.beforeSend(plain.id);
    assert(!result.cancel, JSON.stringify(controller.snapshot(plain.id)));
  });
  // Draft persistence through the actual plain-text MIME encoder and reopen.
  await check("Plain text: saved and reopened draft has one fresh block", async () => {
    const saved = await messenger.compose.saveMessage(plain.id, { mode: "draft" });
    const draft = await messenger.compose.beginNew(saved.messages[0].id, { isPlainText: true });
    tabs.push(draft.id);
    await waitFor(() => controller.snapshot(draft.id).rows.length === 1, "draft rehashed");
    await controller.state(draft.id).render;
    const details = await messenger.compose.getComposeDetails(draft.id);
    assert(details.isPlainText, "Reopened draft changed format");
    assert(details.plainTextBody.split(TITLE).length - 1 === 1, "Duplicate plain draft title");
    assert(details.plainTextBody.split(START).length - 1 === 1, `Wrong plain draft markers: ${JSON.stringify({ plain: details.isPlainText, text: details.plainTextBody, editor: await editorState(draft.id) })}`);
    assert(details.plainTextBody.includes(abcHash), "Draft hash missing");
    const converted = await messenger.compose.beginNew(saved.messages[0].id, { isPlainText: false });
    tabs.push(converted.id);
    await waitFor(() => controller.snapshot(converted.id).rows.length === 1, "plain draft converted to HTML");
    await controller.state(converted.id).render;
    const convertedState = await editorState(converted.id);
    assert(convertedState.text.replace(/\s+/g, " ").split(TITLE).length - 1 === 1, `Duplicate converted block: ${convertedState.html}`);
  });
  await check("Compose windows maintain independent checksums", async () => {
    assert(controller.snapshot(html.id).total === 0 && controller.snapshot(plain.id).total === 1, "Cross-window state leak");
    await messenger.compose.removeAttachment(plain.id, plainAttachment.id);
    await waitFor(async () => (await editorState(plain.id)).blocks === 0, "plain final block removed");
  });
  await check("Quoted checksum blocks survive updates to current attachments", async () => {
    const quoted = await messenger.compose.beginNew({
      body: '<p>Ответ</p><blockquote><div data-automailhash="v1">Old quoted hash</div></blockquote>', isPlainText: false,
    });
    tabs.push(quoted.id);
    await waitFor(() => controller.tabs.has(quoted.id), "quote editor initialized");
    const attachment = await messenger.compose.addAttachment(quoted.id, { file: new File(["abc"], "new.txt") });
    await waitFor(async () => (await editorState(quoted.id)).text.includes(abcHash), "quoted reply checksum");
    assert((await editorState(quoted.id)).blocks === 2, "Quoted block overwritten");
    await messenger.compose.removeAttachment(quoted.id, attachment.id);
    await waitFor(async () => (await editorState(quoted.id)).blocks === 1, "own reply block removed");
    assert((await editorState(quoted.id)).text.includes("Old quoted hash"), "Quoted block deleted");
  });
  let queuedSourceId;
  await check("Actual send pipeline and re-editing a queued message keep one block", async () => {
    const sendTab = await messenger.compose.beginNew({ to: ["recipient@example.invalid"], subject: "Local queue regression", body: "<p>Test send</p>", isPlainText: false });
    tabs.push(sendTab.id);
    await messenger.compose.addAttachment(sendTab.id, { file: new File(["abc"], "file.txt") });
    await waitFor(async () => (await editorState(sendTab.id)).text.includes(abcHash), "send checksum ready");
    await check("Compose popup displays status and its retry button recalculates", async () => {
      await messenger.windows.update(sendTab.windowId, { focused: true });
      await messenger.composeAction.openPopup();
      const getPopup = () => messenger.extension.getViews({ type: "popup" })[0];
      await waitFor(() => getPopup()?.document.querySelector("#summary")?.textContent.includes("Готово: 1 из 1"), "popup status");
      const entry = [...controller.state(sendTab.id).entries.values()][0];
      getPopup().document.querySelector("#retry").click();
      await waitFor(() => [...controller.state(sendTab.id).entries.values()][0] !== entry, "popup retry");
      await waitFor(() => controller.snapshot(sendTab.id).pending === 0, "popup retry finished");
      assert(controller.snapshot(sendTab.id).errors.length === 0, "Popup retry caused error");
      getPopup().close();
    });
    const flatten = part => [part, ...(part.parts || []).flatMap(flatten)];
    for (let attempt = 0, tab = sendTab; attempt < 2; attempt++) {
      const sent = await messenger.compose.sendMessage(tab.id, { mode: "sendLater" });
      assert(sent.messages.length, `No queued message returned: ${JSON.stringify(sent)}`);
      queuedSourceId = sent.messages[0].id;
      const full = await messenger.messages.getFull(sent.messages[0].id);
      const body = flatten(full).find(part => part.contentType === "text/html")?.body;
      assert(body, `Missing queued HTML: ${JSON.stringify(full)}`);
      const bodyText = new DOMParser().parseFromString(body, "text/html").body.textContent.replace(/\s+/g, " ");
      assert(bodyText.split(TITLE).length - 1 === 1, `Wrong block count after attempt ${attempt + 1}: ${body}`);
      if (attempt === 0) {
        tab = await messenger.compose.beginNew(sent.messages[0].id);
        tabs.push(tab.id);
        await waitFor(() => controller.snapshot(tab.id).rows.length === 1, "re-send ready");
        await controller.state(tab.id).render;
      }
    }
  });
  await check("Forwarding an AutoMailHash message replaces the old block instead of duplicating it", async () => {
    const forwarded = await messenger.compose.beginForward(queuedSourceId, "forwardInline", { to: ["recipient@example.invalid"] });
    tabs.push(forwarded.id);
    await waitFor(() => controller.snapshot(forwarded.id).rows.length === 1, "forward attachment ready");
    await controller.state(forwarded.id).render;
    const state = await editorState(forwarded.id);
    assert(state.text.replace(/\s+/g, " ").split(TITLE).length - 1 === 1, `Duplicate forwarded block: ${state.html}`);
    const queued = await messenger.compose.sendMessage(forwarded.id, { mode: "sendLater" });
    const flatten = part => [part, ...(part.parts || []).flatMap(flatten)];
    const full = await messenger.messages.getFull(queued.messages[0].id);
    const body = flatten(full).find(part => part.contentType === "text/html")?.body;
    assert(body, "Forwarded queued HTML missing");
    assert(new DOMParser().parseFromString(body, "text/html").body.textContent.replace(/\s+/g, " ").split(TITLE).length - 1 === 1, `Forwarded outgoing MIME has duplicate blocks: ${body}`);
  });
  await check("Re-sending HTML with stripped attributes replaces the legacy block", async () => {
    const full = await messenger.messages.getFull(queuedSourceId);
    const flatten = part => [part, ...(part.parts || []).flatMap(flatten)];
    const original = new DOMParser().parseFromString(flatten(full).find(part => part.contentType === "text/html").body, "text/html");
    for (const node of original.querySelectorAll("[data-automailhash]")) {
      node.removeAttribute("data-automailhash");
      node.removeAttribute("data-automailhash-owner");
    }
    const legacyBody = `<div class="moz-forward-container">${original.body.innerHTML}</div>${original.body.innerHTML}`;
    const resend = await messenger.compose.beginNew({ to: ["recipient@example.invalid"], body: legacyBody, isPlainText: false });
    tabs.push(resend.id);
    await messenger.compose.addAttachment(resend.id, { file: new File(["xyz"], "replacement.txt") });
    await waitFor(() => controller.snapshot(resend.id).rows.length === 1, "legacy body rehashed");
    await controller.state(resend.id).render;
    const state = await editorState(resend.id);
    assert(state.text.replace(/\s+/g, " ").split(TITLE).length - 1 === 1, `Legacy duplicate: ${state.html}`);
    assert(!state.text.includes(abcHash) && state.text.includes("replacement.txt"), "Legacy checksum was not replaced");
  });
  const optionsTab = await messenger.compose.beginNew({ to: ["recipient@example.invalid"], subject: "Per-message options", body: "<p>Options test</p>", isPlainText: false });
  tabs.push(optionsTab.id);
  await messenger.compose.addAttachment(optionsTab.id, { file: new File(["abc"], "abc.txt") });
  await waitFor(() => controller.snapshot(optionsTab.id).rows.length === 1, "options attachment ready");
  await messenger.windows.update(optionsTab.windowId, { focused: true });
  await messenger.composeAction.openPopup();
  const getPopup = () => messenger.extension.getViews({ type: "popup" })[0];
  await waitFor(() => getPopup()?.document.querySelector("#algorithm")?.value === "SHA-256", "options initialized");
  for (const algorithm of Object.keys(ALGORITHMS)) {
    await check(`Popup algorithm selection: ${algorithm} recalculates and replaces the block`, async () => {
      const popup = getPopup();
      const select = popup.document.querySelector("#algorithm");
      await waitFor(() => !select.disabled, "algorithm select enabled");
      select.value = algorithm;
      select.dispatchEvent(new popup.Event("change", { bubbles: true }));
      await waitFor(() => {
        const state = controller.snapshot(optionsTab.id);
        return state.algorithm === algorithm && state.rows.length === 1 && state.pending === 0;
      }, `${algorithm} hash ready`);
      await controller.state(optionsTab.id).render;
      let expected = "900150983cd24fb0d6963f7d28e17f72";
      if (algorithm !== "MD5") {
        expected = Array.from(new Uint8Array(await crypto.subtle.digest(algorithm, new TextEncoder().encode("abc"))), byte => byte.toString(16).padStart(2, "0")).join("");
      }
      const state = await editorState(optionsTab.id);
      assert(state.blocks === 1 && state.text.includes(checksumTitle(algorithm)), `Wrong ${algorithm} block: ${state.html}`);
      assert(state.text.includes(`[${expected}] - abc.txt`), `Wrong ${algorithm} digest: ${state.text}`);
      await waitFor(() => !select.disabled, "settings applied");
    });
  }
  await check("Closing the popup preserves this letter's settings and other letters keep defaults", async () => {
    getPopup().close();
    await messenger.composeAction.openPopup();
    await waitFor(() => getPopup()?.document.querySelector("#algorithm")?.value === "MD5", "selected algorithm restored");
    assert(controller.snapshot(html.id).algorithm === "SHA-256" && controller.snapshot(html.id).enabled, "Settings leaked to another letter");
  });
  await check("Popup opt-out removes the block, stops hashing additions and can be re-enabled", async () => {
    getPopup().document.querySelector("#enabled").click();
    await waitFor(async () => !controller.snapshot(optionsTab.id).enabled && (await editorState(optionsTab.id)).blocks === 0, "letter disabled");
    await messenger.compose.addAttachment(optionsTab.id, { file: new File(["def"], "second.txt") });
    await waitFor(() => controller.snapshot(optionsTab.id).total === 2, "disabled attachment tracked");
    await pause(200);
    assert(controller.state(optionsTab.id).entries.size === 0, "Disabled letter hashes attachments");
    assert((await editorState(optionsTab.id)).blocks === 0, "Disabled block returned");
    await waitFor(() => !getPopup().document.querySelector("#enabled").disabled, "opt-out applied");
    getPopup().document.querySelector("#enabled").click();
    await waitFor(() => controller.snapshot(optionsTab.id).rows.length === 2, "letter re-enabled");
    await controller.state(optionsTab.id).render;
    assert((await editorState(optionsTab.id)).blocks === 1 && controller.snapshot(optionsTab.id).algorithm === "MD5", "Re-enable failed");
  });
  await check("Actual send of an opted-out letter contains no checksum block", async () => {
    await waitFor(() => !getPopup().document.querySelector("#enabled").disabled, "settings enabled for opt-out");
    getPopup().document.querySelector("#enabled").click();
    await waitFor(async () => !controller.snapshot(optionsTab.id).enabled && (await editorState(optionsTab.id)).blocks === 0, "opt-out before send");
    getPopup().close();
    const queued = await messenger.compose.sendMessage(optionsTab.id, { mode: "sendLater" });
    const flatten = part => [part, ...(part.parts || []).flatMap(flatten)];
    const full = await messenger.messages.getFull(queued.messages[0].id);
    // With the styled checksum block removed, Thunderbird may choose text/plain.
    const body = flatten(full).filter(part => /^text\/(html|plain)$/.test(part.contentType)).map(part => part.body || "").join("\n");
    assert(body.includes("Options test") && !body.includes("data-automailhash") && !body.includes("AutoMailHash"), `Opt-out ignored by send: ${body}`);
  });
  await check("Plain-text algorithm switching updates markers and preserves full SHA-512", async () => {
    const plainOptions = await messenger.compose.beginNew({ to: ["recipient@example.invalid"], subject: "Plain checksum options", plainTextBody: "Text and signature", isPlainText: true });
    tabs.push(plainOptions.id);
    await messenger.compose.addAttachment(plainOptions.id, { file: new File(["abc"], "abc.txt") });
    await controller.configure(plainOptions.id, { algorithm: "SHA-512" });
    await waitFor(() => controller.snapshot(plainOptions.id).rows.length === 1, "plain SHA-512 ready");
    await controller.state(plainOptions.id).render;
    const details = await messenger.compose.getComposeDetails(plainOptions.id);
    const digest = controller.snapshot(plainOptions.id).rows[0].hash;
    assert(details.isPlainText && details.plainTextBody.includes(blockStart("SHA-512")), "Wrong plain algorithm marker");
    assert(digest.length === 128 && details.plainTextBody.includes(`[${digest}] - abc.txt`), "Plain SHA-512 digest split or lost");
    assert(!details.plainTextBody.includes(START), "Old plain algorithm block remains");
    const queued = await messenger.compose.sendMessage(plainOptions.id, { mode: "sendLater" });
    const flatten = part => [part, ...(part.parts || []).flatMap(flatten)];
    const full = await messenger.messages.getFull(queued.messages[0].id);
    const body = flatten(full).find(part => part.contentType === "text/plain" && part.body?.includes("AutoMailHash"))?.body;
    assert(body?.includes(blockStart("SHA-512")) && body.includes(digest), `Send lost selected algorithm or digest: ${body}`);
  });
  await report({ ok: true, results, version: await messenger.runtime.getBrowserInfo() });
}

main().catch(async error => {
  await report({ ok: false, results, error: `${error.message}\n${error.stack}` });
}).finally(async () => {
  for (const tabId of tabs) {
    await messenger.compose.setComposeDetails(tabId, { isModified: false }).catch(() => {});
    await messenger.tabs.remove(tabId).catch(() => {});
  }
});
