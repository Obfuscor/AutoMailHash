import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hashFile } from "../src/hash.js";
import { ALGORITHMS } from "../src/model.js";

for (const algorithm of Object.keys(ALGORITHMS)) for (const [name, data] of [
  ["empty", new Uint8Array()],
  ["abc", new TextEncoder().encode("abc")],
  ["unicode", new TextEncoder().encode("Привет, мир! 📎\r\n")],
  ["binary across chunk boundaries", Uint8Array.from({ length: 1024 * 1024 + 173 }, (_, i) => i % 251)],
]) {
  test(`${algorithm}: ${name}`, async () => {
    const file = new File([data], name);
    const expected = createHash(algorithm.toLowerCase().replace("-", "")).update(data).digest("hex");
    assert.equal(await hashFile(file, 8191, algorithm), expected);
  });
}

test("hash reads bounded slices instead of the whole file", async () => {
  const calls = [];
  const file = new File([new Uint8Array(35)], "test");
  const wrapped = { size: file.size, slice(start, end) { calls.push([start, end]); return file.slice(start, end); } };
  await hashFile(wrapped, 10);
  assert.deepEqual(calls, [[0, 10], [10, 20], [20, 30], [30, 40]]);
});

test("file read failures reject instead of producing an incorrect checksum", async () => {
  await assert.rejects(hashFile({ size: 1, slice() { throw new Error("read failed"); } }), /read failed/);
});

test("unknown algorithms are rejected before reading data", async () => {
  await assert.rejects(hashFile({ size: 1, slice() { throw new Error("must not read"); } }, 1024, "unknown"), /Неизвестный алгоритм/);
});
