import { EditorBlock } from "./editor.js";

if (!globalThis.__autoMailHashInstalled) {
  globalThis.__autoMailHashInstalled = true;
  let editor;
  const initialized = messenger.runtime.sendMessage({ type: "automailhash:init" }).then(config => {
    editor = new EditorBlock(document, config);
  });
  messenger.runtime.onMessage.addListener(message => {
    if (message.type !== "automailhash:render" && message.type !== "automailhash:error") return;
    return initialized.then(() => {
      if (message.type === "automailhash:error") {
        window.alert(message.error);
      } else {
        editor.update(message.rows, message.options);
        return { ok: true };
      }
    });
  });
  initialized.then(() => messenger.runtime.sendMessage({ type: "automailhash:ready" })).catch(error => {
    console.error("AutoMailHash editor:", error);
    messenger.runtime.sendMessage({ type: "automailhash:editor-error", error: error.message }).catch(console.error);
  });
  window.addEventListener("unload", () => editor?.destroy(), { once: true });
}
