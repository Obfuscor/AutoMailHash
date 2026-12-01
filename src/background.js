import { AttachmentController } from "./controller.js";
import { HashPool } from "./hash-pool.js";

const pool = new HashPool(messenger.runtime.getURL("hash-worker.js"));
export const controller = new AttachmentController({
  list: tabId => messenger.compose.listAttachments(tabId),
  read: id => messenger.compose.getAttachmentFile(id),
  hash: (file, signal, algorithm) => pool.hash(file, signal, algorithm),
  publish: async (tabId, rows, options) => {
    const reply = await messenger.tabs.sendMessage(tabId, { type: "automailhash:render", rows, options });
    if (!reply?.ok) throw new Error("Редактор письма недоступен");
  },
  status: (tabId, state) => {
    const error = state.errors.length > 0;
    const text = error ? "!" : !state.enabled ? "—" : state.pending ? "…" : state.total ? String(state.rows.length) : "";
    messenger.composeAction.setBadgeText({ tabId, text }).catch(() => {});
    messenger.composeAction.setBadgeBackgroundColor({ tabId, color: error ? "#b42318" : "#27634d" }).catch(() => {});
    messenger.composeAction.setTitle({ tabId, title: error ? `AutoMailHash: ${state.errors.join("; ")}` :
      !state.enabled ? "AutoMailHash: отключено для этого письма" :
      state.pending ? `AutoMailHash: ${state.algorithm}, расчёт ${state.pending} вложений` : `AutoMailHash: ${state.algorithm}, готово ${state.rows.length}` }).catch(() => {});
  },
});

const sync = tabId => controller.sync(tabId).catch(error => console.error("AutoMailHash:", error));
messenger.compose.onAttachmentAdded.addListener(tab => sync(tab.id));
messenger.compose.onAttachmentRemoved.addListener(tab => sync(tab.id));
messenger.tabs.onRemoved.addListener(tabId => controller.close(tabId));
messenger.compose.onBeforeSend.addListener(async tab => {
  const result = await controller.beforeSend(tab.id);
  if (result.cancel) {
    const error = controller.snapshot(tab.id).errors.join("\n");
    await messenger.tabs.sendMessage(tab.id, { type: "automailhash:error", error }).catch(() => {
      messenger.composeAction.openPopup().catch(console.error);
    });
  }
  return result;
});

messenger.runtime.onMessage.addListener((message, sender) => {
  if (message.type === "automailhash:init" && sender.tab) {
    return messenger.compose.getComposeDetails(sender.tab.id).then(details => ({
      isPlainText: details.isPlainText,
      adoptDraft: details.type !== "reply",
    }));
  }
  if (message.type === "automailhash:ready" && sender.tab) {
    // Return immediately: rendering sends a message back to this compose script.
    sync(sender.tab.id);
    controller.render(sender.tab.id);
    return Promise.resolve({ ok: true });
  }
  if (message.type === "automailhash:editor-error" && sender.tab) {
    controller.state(sender.tab.id).error = `Редактор AutoMailHash недоступен: ${message.error}`;
    controller.notify(sender.tab.id);
    return Promise.resolve({ ok: true });
  }
  // Only extension-owned pages may query status or request retries for another tab.
  // Thunderbird associates a compose popup with sender.tab as well.
  // Authenticate its extension identity and URL, rather than rejecting all tabs.
  if (sender.id !== messenger.runtime.id || sender.url !== messenger.runtime.getURL("popup.html")) return;
  if (!Number.isInteger(message.tabId)) return Promise.reject(new Error("Окно создания письма недоступно"));
  if (message.type === "automailhash:status") return Promise.resolve(controller.snapshot(message.tabId));
  if (message.type === "automailhash:configure") return controller.configure(message.tabId, message.options);
  if (message.type === "automailhash:retry") {
    return controller.sync(message.tabId, { force: true }).then(() => controller.render(message.tabId)).then(() => ({ ok: true }));
  }
});

async function start() {
  await messenger.composeScripts.register({ js: [{ file: "compose.js" }] });
  for (const tab of await messenger.tabs.query({ type: "messageCompose" })) {
    await messenger.tabs.executeScript(tab.id, { file: "compose.js" }).catch(console.error);
  }
}
export const startup = start();
startup.catch(console.error);

// Thunderbird has no attachment-renamed event. Refresh names and recover failed editor updates.
setInterval(() => {
  for (const [tabId, state] of controller.tabs) if (!state.sending) sync(tabId);
}, 1500);
