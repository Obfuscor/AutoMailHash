import { test } from "node:test";
import assert from "node:assert/strict";
import { AttachmentController } from "../src/controller.js";
import { hashFile } from "../src/hash.js";

const attachment = (id, name = `${id}.txt`) => ({ id, name, size: 3 });
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup(options = {}) {
  const data = new Map([[1, [attachment(10), attachment(11)]]]);
  const bodies = new Map();
  const files = new Map([[10, new File(["abc"], "10.txt")], [11, new File(["def"], "11.txt")]]);
  const controller = new AttachmentController({
    list: async tabId => data.get(tabId) || [],
    read: async id => files.get(id),
    hash: (file, signal, algorithm) => hashFile(file, undefined, algorithm),
    publish: async (tabId, rows) => bodies.set(tabId, structuredClone(rows)),
    ...options,
  });
  const settled = async tabId => {
    await controller.sync(tabId);
    await Promise.all([...controller.state(tabId).entries.values()].map(entry => entry.promise));
    await controller.state(tabId).render;
  };
  return { controller, data, bodies, files, settled };
}

test("rows appear immediately after each calculation, keeping attachment order", async () => {
  const jobs = new Map();
  const { controller, bodies } = setup({ hash: file => new Promise(resolve => jobs.set(file.name, resolve)) });
  await controller.sync(1);
  await tick();
  jobs.get("11.txt")("b".repeat(64));
  await tick();
  await controller.state(1).render;
  assert.deepEqual(bodies.get(1).map(row => row.id), [11]);
  jobs.get("10.txt")("a".repeat(64));
  await tick();
  await controller.state(1).render;
  assert.deepEqual(bodies.get(1).map(row => row.id), [10, 11]);
});

test("removed attachment cannot reappear when its earlier hash completes", async () => {
  const jobs = [];
  const { controller, data, bodies } = setup({ hash: () => new Promise(resolve => jobs.push(resolve)) });
  await controller.sync(1);
  await tick();
  data.set(1, []);
  await controller.sync(1);
  jobs.forEach(resolve => resolve("a".repeat(64)));
  await tick();
  await controller.state(1).render;
  assert.deepEqual(bodies.get(1), []);
  assert.equal(controller.snapshot(1).pending, 0);
});

test("renaming and duplicate names are tracked by attachment id", async () => {
  const { controller, data, bodies, settled } = setup();
  await settled(1);
  data.set(1, [attachment(10, "same.txt"), attachment(11, "same.txt")]);
  await settled(1);
  assert.equal(bodies.get(1).length, 2);
  assert.notEqual(bodies.get(1)[0].hash, bodies.get(1)[1].hash);
  assert.equal(bodies.get(1)[1].name, "same.txt");
});

test("beforeSend re-reads changed bytes even when name, size and id are unchanged", async () => {
  const { controller, files, bodies, settled } = setup();
  await settled(1);
  const before = bodies.get(1)[0].hash;
  files.set(10, new File(["xyz"], "10.txt"));
  assert.deepEqual(await controller.beforeSend(1), {});
  assert.notEqual(bodies.get(1)[0].hash, before);
  assert.equal(bodies.get(1)[0].hash, await hashFile(files.get(10)));
});

test("hash errors stop sending and retry can recover", async () => {
  let fail = true;
  const { controller, settled } = setup({ read: async id => {
    if (fail) throw new Error("Файл недоступен");
    return new File([String(id)], "file.txt");
  } });
  await settled(1);
  assert.deepEqual(await controller.beforeSend(1), { cancel: true });
  assert.match(controller.snapshot(1).errors.join("\n"), /Файл недоступен/);
  fail = false;
  assert.deepEqual(await controller.beforeSend(1), {});
  assert.deepEqual(controller.snapshot(1).errors, []);
});

test("editor failure stops sending rather than sending missing or stale rows", async () => {
  const { controller } = setup({ publish: async () => { throw new Error("editor unavailable"); } });
  assert.deepEqual(await controller.beforeSend(1), { cancel: true });
  assert.match(controller.snapshot(1).errors.join("\n"), /editor unavailable/);
});

test("compose windows have independent attachment states and closing aborts work", async () => {
  const { controller, data, bodies, settled } = setup();
  data.set(2, [attachment(11)]);
  await Promise.all([settled(1), settled(2)]);
  assert.equal(bodies.get(1).length, 2);
  assert.equal(bodies.get(2).length, 1);
  const state = controller.state(1);
  controller.close(1);
  assert.equal(state.entries.get(10).abort.signal.aborted, true);
  assert.equal(controller.tabs.has(1), false);
  assert.equal(controller.snapshot(2).total, 1);
});

test("attachment-list errors are visible and prevent sending", async () => {
  const { controller } = setup({ list: async () => { throw new Error("list unavailable"); } });
  await assert.rejects(controller.sync(1), /list unavailable/);
  assert.match(controller.snapshot(1).errors.join("\n"), /list unavailable/);
  assert.deepEqual(await controller.beforeSend(1), { cancel: true });
});

test("changing algorithms replaces cached hashes and uses that algorithm before send", async () => {
  const { controller, files, bodies, settled } = setup();
  await settled(1);
  await controller.configure(1, { algorithm: "SHA-512" });
  await settled(1);
  assert.equal(controller.snapshot(1).algorithm, "SHA-512");
  assert.equal(bodies.get(1)[0].hash, await hashFile(files.get(10), undefined, "SHA-512"));
  assert.deepEqual(await controller.beforeSend(1), {});
  assert.equal(bodies.get(1)[0].hash.length, 128);
});

test("disabled letters do not hash added files and do not restore the block on send", async () => {
  let reads = 0;
  const { controller, data, bodies, settled } = setup({ read: async () => { reads++; return new File(["abc"], "test"); } });
  await settled(1);
  await controller.configure(1, { enabled: false });
  const previousReads = reads;
  data.set(1, [attachment(10), attachment(11), attachment(12)]);
  await settled(1);
  assert.equal(reads, previousReads);
  assert.deepEqual(bodies.get(1), []);
  assert.equal(controller.snapshot(1).total, 3);
  assert.equal(controller.snapshot(1).pending, 0);
  assert.deepEqual(await controller.beforeSend(1), {});
  assert.equal(reads, previousReads);
  assert.deepEqual(bodies.get(1), []);
  await controller.configure(1, { enabled: true });
  await settled(1);
  assert.equal(bodies.get(1).length, 3);
});

test("disabling aborts in-flight work and late results cannot restore rows", async () => {
  const jobs = [];
  const { controller, bodies } = setup({ hash: (file, signal) => new Promise(resolve => jobs.push({ resolve, signal })) });
  await controller.sync(1);
  await tick();
  await controller.configure(1, { enabled: false });
  assert.ok(jobs.every(job => job.signal.aborted));
  jobs.forEach(job => job.resolve("a".repeat(64)));
  await tick();
  await controller.state(1).render;
  assert.deepEqual(bodies.get(1), []);
  assert.equal(controller.snapshot(1).enabled, false);
});

test("algorithm changes cancel previous work and do not mix digest types", async () => {
  const jobs = [];
  const { controller, bodies } = setup({ hash: (file, signal, algorithm) => new Promise(resolve => jobs.push({ resolve, signal, algorithm })) });
  await controller.sync(1);
  await tick();
  await controller.configure(1, { algorithm: "MD5" });
  await tick();
  for (const job of jobs) job.resolve("a".repeat(job.algorithm === "MD5" ? 32 : 64));
  await tick();
  await controller.state(1).render;
  assert.equal(bodies.get(1).length, 2);
  assert.ok(bodies.get(1).every(row => row.hash.length === 32));
  assert.equal(controller.snapshot(1).algorithm, "MD5");
});

test("options affect only their compose window and are validated before mutation", async () => {
  const { controller, data, settled } = setup();
  data.set(2, [attachment(11)]);
  await Promise.all([settled(1), settled(2)]);
  await controller.configure(1, { algorithm: "MD5", enabled: false });
  assert.equal(controller.snapshot(2).algorithm, "SHA-256");
  assert.equal(controller.snapshot(2).enabled, true);
  await assert.rejects(controller.configure(1, { algorithm: "unknown", enabled: true }), /Неизвестный/);
  assert.equal(controller.snapshot(1).enabled, false);
  controller.state(2).sending = true;
  await assert.rejects(controller.configure(2, { enabled: false }), /завершения отправки/);
});
