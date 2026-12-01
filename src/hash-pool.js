import { DEFAULT_ALGORITHM } from "./model.js";

export class HashPool {
  constructor(workerUrl, limit = 2) {
    this.workerUrl = workerUrl;
    this.limit = limit;
    this.active = 0;
    this.queue = [];
  }

  hash(file, signal, algorithm = DEFAULT_ALGORITHM) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new DOMException("Aborted", "AbortError"));
      const job = { file, algorithm, signal, resolve, reject, worker: null, done: false };
      job.finish = (error, hash) => {
        if (job.done) return;
        job.done = true;
        signal.removeEventListener("abort", job.abort);
        if (job.worker) {
          job.worker.terminate();
          this.active--;
        }
        error ? reject(error) : resolve(hash);
        this.pump();
      };
      job.abort = () => job.finish(new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", job.abort, { once: true });
      this.queue.push(job);
      this.pump();
    });
  }

  pump() {
    while (this.active < this.limit && this.queue.length) {
      const job = this.queue.shift();
      if (job.done) continue;
      try {
        job.worker = new Worker(this.workerUrl);
        this.active++;
        job.worker.onmessage = ({ data }) => job.finish(data.error ? new Error(data.error) : null, data.hash);
        job.worker.onerror = event => job.finish(new Error(event.message || "Ошибка расчёта контрольной суммы"));
        job.worker.postMessage({ file: job.file, algorithm: job.algorithm });
      } catch (error) {
        job.finish(error);
      }
    }
  }
}
