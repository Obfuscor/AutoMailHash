import { DEFAULT_ALGORITHM, displayName, validateAlgorithm } from "./model.js";

export class AttachmentController {
  constructor({ list, read, hash, publish, status = () => {} }) {
    Object.assign(this, { list, read, hash, publish, status });
    this.tabs = new Map();
  }

  state(tabId) {
    if (!this.tabs.has(tabId)) {
      this.tabs.set(tabId, {
        entries: new Map(), order: [], sync: Promise.resolve(), render: Promise.resolve(),
        sending: false, closed: false, error: null,
        enabled: true, algorithm: DEFAULT_ALGORITHM,
      });
    }
    return this.tabs.get(tabId);
  }

  snapshot(tabId) {
    const state = this.tabs.get(tabId);
    if (!state) return { total: 0, pending: 0, rows: [], errors: [], enabled: true, algorithm: DEFAULT_ALGORITHM };
    const entries = state.order.map(id => state.entries.get(id)).filter(Boolean);
    return {
      enabled: state.enabled,
      algorithm: state.algorithm,
      total: state.order.length,
      pending: entries.filter(entry => !entry.hash && !entry.error).length,
      rows: entries.filter(entry => entry.hash).map(({ id, name, hash }) => ({ id, name, hash })),
      errors: [...entries.filter(entry => entry.error).map(entry => `${displayName(entry.name)}: ${entry.error}`),
        ...(state.error ? [state.error] : [])],
    };
  }

  notify(tabId) {
    this.status(tabId, this.snapshot(tabId));
  }

  render(tabId) {
    const state = this.state(tabId);
    state.render = state.render.catch(() => {}).then(async () => {
      if (state.closed || state.sending) return;
      try {
        const snapshot = this.snapshot(tabId);
        await this.publish(tabId, snapshot.rows, { algorithm: snapshot.algorithm, enabled: snapshot.enabled });
        state.error = null;
      } catch (error) {
        state.error = `Не удалось обновить блок: ${error.message}`;
        throw error;
      } finally {
        if (!state.closed) this.notify(tabId);
      }
    });
    // Background updates must not become unhandled rejections; beforeSend checks errors.
    state.render.catch(() => {});
    return state.render;
  }

  createEntry(tabId, attachment) {
    const state = this.state(tabId);
    const entry = { ...attachment, algorithm: state.algorithm, abort: new AbortController(), hash: null, error: null };
    state.entries.set(attachment.id, entry);
    entry.promise = (async () => {
      try {
        const file = await this.read(attachment.id);
        if (entry.abort.signal.aborted) return;
        const hash = await this.hash(file, entry.abort.signal, entry.algorithm);
        if (!entry.abort.signal.aborted) entry.hash = hash;
      } catch (error) {
        if (!entry.abort.signal.aborted) entry.error = error.message || String(error);
      } finally {
        if (!state.closed && state.entries.get(entry.id) === entry) {
          this.notify(tabId);
          if (!state.sending) this.render(tabId);
        }
      }
    })();
    return entry;
  }

  sync(tabId, { force = false, retry = false } = {}) {
    const state = this.state(tabId);
    state.sync = state.sync.catch(() => {}).then(async () => {
      if (state.closed) return;
      const attachments = await this.list(tabId);
      if (state.closed) return;
      const ids = new Set(attachments.map(attachment => attachment.id));
      let changed = JSON.stringify(state.order) !== JSON.stringify([...ids]);
      for (const [id, entry] of state.entries) {
        if (!ids.has(id)) {
          entry.abort.abort();
          state.entries.delete(id);
          changed = true;
        }
      }
      state.order = attachments.map(attachment => attachment.id);
      for (const attachment of attachments) {
        if (!state.enabled) continue;
        const entry = state.entries.get(attachment.id);
        if (!entry || force || (retry && entry.error) || entry.size !== attachment.size) {
          entry?.abort.abort();
          this.createEntry(tabId, attachment);
          changed = true;
        } else if (entry.name !== attachment.name) {
          entry.name = attachment.name;
          changed = true;
        }
      }
      this.notify(tabId);
      if ((changed || state.error) && !state.sending) this.render(tabId);
    }).catch(error => {
      if (!state.closed) {
        state.error = `Не удалось прочитать вложения: ${error.message}`;
        this.notify(tabId);
      }
      throw error;
    });
    return state.sync;
  }

  async configure(tabId, options) {
    const state = this.state(tabId);
    if (state.sending) throw new Error("Дождитесь завершения отправки письма");
    const algorithm = validateAlgorithm(options.algorithm ?? state.algorithm);
    const enabled = options.enabled ?? state.enabled;
    if (typeof enabled !== "boolean") throw new Error("Некорректное состояние переключателя");
    if (state.algorithm === algorithm && state.enabled === enabled) return this.snapshot(tabId);
    state.algorithm = algorithm;
    state.enabled = enabled;
    state.error = null;
    for (const entry of state.entries.values()) entry.abort.abort();
    state.entries.clear();
    this.notify(tabId);
    // Remove old-algorithm rows immediately; completed new jobs publish progressively.
    const removal = this.render(tabId);
    await this.sync(tabId);
    await removal;
    return this.snapshot(tabId);
  }

  async beforeSend(tabId) {
    const state = this.state(tabId);
    state.sending = true;
    try {
      await state.render.catch(() => {});
      state.error = null;
      if (!state.enabled) {
        // Opting out must not read/hash attachments or restore the block on send.
        await this.publish(tabId, [], { algorithm: state.algorithm, enabled: false });
        this.notify(tabId);
        return {};
      }
      // Re-read bytes, also detecting replacements which retain name and size.
      await this.sync(tabId, { force: true });
      await Promise.all([...state.entries.values()].map(entry => entry.promise));
      const result = this.snapshot(tabId);
      if (result.pending || result.errors.length) {
        throw new Error(result.errors.join("\n") || "Расчёт ещё не завершён");
      }
      await this.publish(tabId, result.rows, { algorithm: result.algorithm, enabled: true });
      state.error = null;
      this.notify(tabId);
      return {};
    } catch (error) {
      state.error = `Отправка остановлена. ${error.message}`;
      this.notify(tabId);
      return { cancel: true };
    } finally {
      state.sending = false;
    }
  }

  close(tabId) {
    const state = this.tabs.get(tabId);
    if (!state) return;
    state.closed = true;
    for (const entry of state.entries.values()) entry.abort.abort();
    this.tabs.delete(tabId);
  }
}
