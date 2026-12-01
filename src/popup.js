import { ALGORITHMS } from "./model.js";

async function main() {
  const summary = document.querySelector("#summary");
  const errors = document.querySelector("#errors");
  const retry = document.querySelector("#retry");
  const enabled = document.querySelector("#enabled");
  const algorithm = document.querySelector("#algorithm");
  let busy = false;
  for (const name of Object.keys(ALGORITHMS)) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name;
    algorithm.append(option);
  }
  const [tab] = await messenger.tabs.query({ active: true, currentWindow: true, type: "messageCompose" });
  if (!tab) {
    summary.textContent = "Окно создания письма недоступно. Откройте AutoMailHash из редактора письма.";
    retry.disabled = true;
    enabled.disabled = true;
    algorithm.disabled = true;
    return;
  }
  async function refresh() {
    if (busy) return;
    const state = await messenger.runtime.sendMessage({ type: "automailhash:status", tabId: tab.id });
    if (busy) return;
    if (!state || !Array.isArray(state.errors) || !Array.isArray(state.rows)) {
      throw new Error("Не удалось получить состояние AutoMailHash. Откройте окно дополнения заново.");
    }
    enabled.checked = state.enabled;
    algorithm.value = state.algorithm;
    algorithm.disabled = !state.enabled;
    retry.disabled = !state.enabled;
    summary.textContent = state.errors.length ? "Есть ошибка. Проверьте её перед отправкой." :
      !state.enabled ? "Контрольные суммы для этого письма отключены. Блок не будет добавлен при отправке." :
      state.pending ? `Рассчитываем: ${state.pending}. Готово: ${state.rows.length} из ${state.total}.` :
        state.total ? `Готово: ${state.rows.length} из ${state.total}. Алгоритм ${state.algorithm}.` : "В письме пока нет вложений.";
    errors.replaceChildren(...state.errors.map(error => {
      const item = document.createElement("li");
      item.textContent = error;
      return item;
    }));
  }
  async function applyOptions() {
    busy = true;
    enabled.disabled = true;
    algorithm.disabled = true;
    retry.disabled = true;
    try {
      await messenger.runtime.sendMessage({ type: "automailhash:configure", tabId: tab.id,
        options: { enabled: enabled.checked, algorithm: algorithm.value } });
    } catch (error) { summary.textContent = error.message; }
    finally {
      busy = false;
      enabled.disabled = false;
      await refresh();
    }
  }
  enabled.addEventListener("change", () => applyOptions().catch(error => { summary.textContent = error.message; }));
  algorithm.addEventListener("change", () => applyOptions().catch(error => { summary.textContent = error.message; }));
  retry.addEventListener("click", async () => {
    retry.disabled = true;
    try {
      await messenger.runtime.sendMessage({ type: "automailhash:retry", tabId: tab.id });
      await refresh();
    } catch (error) { summary.textContent = error.message; }
    finally { retry.disabled = false; }
  });
  refresh().catch(error => { summary.textContent = error.message; });
  setInterval(() => refresh().catch(error => { summary.textContent = error.message; }), 500);
}
main().catch(error => { document.querySelector("#summary").textContent = error.message; });
