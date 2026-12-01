import { test } from "node:test";
import assert from "node:assert/strict";
import { HashPool } from "../src/hash-pool.js";

function setup(t) {
  const workers = [];
  const previous = globalThis.Worker;
  globalThis.Worker = class {
    constructor() { workers.push(this); this.terminated = false; }
    postMessage(file) { this.file = file; }
    terminate() { this.terminated = true; }
    complete(hash = "a".repeat(64)) { this.onmessage({ data: { hash } }); }
  };
  t.after(() => { globalThis.Worker = previous; });
  return { pool: new HashPool("hash-worker.js", 2), workers };
}

test("hash worker pool limits concurrent file reads and releases workers", async t => {
  const { pool, workers } = setup(t);
  const jobs = [1, 2, 3].map(n => pool.hash(new File([String(n)], `${n}.txt`), new AbortController().signal));
  assert.equal(workers.length, 2);
  workers[0].complete();
  assert.equal(workers.length, 3);
  assert.equal(workers[0].terminated, true);
  workers[1].complete();
  workers[2].complete();
  await Promise.all(jobs);
  assert.equal(pool.active, 0);
});

test("aborting an active job terminates its worker and starts next queued job", async t => {
  const { pool, workers } = setup(t);
  const first = new AbortController();
  const cancelled = pool.hash(new File(["1"], "one"), first.signal);
  const rejection = assert.rejects(cancelled, { name: "AbortError" });
  const second = pool.hash(new File(["2"], "two"), new AbortController().signal);
  const third = pool.hash(new File(["3"], "three"), new AbortController().signal);
  first.abort();
  assert.equal(workers[0].terminated, true);
  assert.equal(workers.length, 3);
  workers[1].complete();
  workers[2].complete();
  await Promise.all([rejection, second, third]);
});

test("aborting a queued job never starts a worker for that file", async t => {
  const { pool, workers } = setup(t);
  const first = pool.hash(new File(["1"], "one"), new AbortController().signal);
  const second = pool.hash(new File(["2"], "two"), new AbortController().signal);
  const abort = new AbortController();
  const cancelled = pool.hash(new File(["3"], "three"), abort.signal);
  const rejection = assert.rejects(cancelled, { name: "AbortError" });
  abort.abort();
  workers[0].complete();
  workers[1].complete();
  await Promise.all([first, second, rejection]);
  assert.equal(workers.length, 2);
});

test("worker jobs receive the selected checksum algorithm alongside the file", async t => {
  const { pool, workers } = setup(t);
  const file = new File(["abc"], "test.txt");
  const result = pool.hash(file, new AbortController().signal, "MD5");
  assert.equal(workers[0].file.file, file);
  assert.equal(workers[0].file.algorithm, "MD5");
  workers[0].complete("a".repeat(32));
  assert.equal((await result).length, 32);
});
