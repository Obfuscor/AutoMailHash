import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { EditorBlock, removePlainDraftBlocks } from "../src/editor.js";
import { ALGORITHMS, TITLE, CREDIT, START, END, plainBlock, checksumTitle, blockStart } from "../src/model.js";

const row = { id: 1, name: "файл.txt", hash: "a".repeat(64) };
function setup(t, html, options) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`);
  const editor = new EditorBlock(dom.window.document, options);
  t.after(() => { editor.destroy(); dom.window.close(); });
  return { document: dom.window.document, editor, window: dom.window };
}

test("block follows signature, preserves original nodes and cursor, updates without duplication", t => {
  const { document, editor } = setup(t, '<p id="text">Письмо</p><div class="moz-signature">С уважением, Иван</div>');
  const text = document.querySelector("#text").firstChild;
  const range = document.createRange();
  range.setStart(text, 3);
  range.collapse(true);
  document.getSelection().addRange(range);
  editor.update([row]);
  editor.update([row, { ...row, id: 2, name: "second.txt" }]);
  assert.equal(document.querySelectorAll("[data-automailhash]").length, 1);
  assert.equal(document.body.lastChild, editor.block);
  assert.equal(document.querySelector("#text").firstChild, text);
  assert.equal(document.getSelection().anchorNode, text);
  assert.equal(document.getSelection().anchorOffset, 3);
  assert.ok(editor.block.textContent.includes(CREDIT));
  assert.equal(editor.block.lastChild.style.fontSize, "10px");
});

test("filenames are text, never markup, and cannot introduce fake rows", t => {
  const { document, editor } = setup(t, "<p>Hi</p>");
  editor.update([{ ...row, name: '<img src=x onerror="alert(1)">\nnext.txt' }]);
  assert.equal(document.querySelector("img"), null);
  assert.match(editor.block.textContent, /<img src=x onerror="alert\(1\)"> next.txt/);
});

test("mutations move block after new signature and restore accidental deletion", async t => {
  const { document, editor } = setup(t, "<p>Hello</p>");
  editor.update([row]);
  const signature = document.createElement("div");
  signature.textContent = "С уважением…";
  document.body.append(signature);
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal(document.body.lastChild, editor.block);
  editor.block.remove();
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal(document.body.lastChild, editor.block);
});

test("removal of last attachment removes own block and preserves quoted blocks", t => {
  const { document, editor } = setup(t, '<blockquote><div data-automailhash="v1">Old checksum</div></blockquote>');
  editor.update([row]);
  editor.update([]);
  assert.equal(document.querySelectorAll("[data-automailhash]").length, 1);
  assert.equal(document.querySelector("blockquote").textContent, "Old checksum");
});

test("HTML drafts adopt only unquoted blocks, remove duplicates and rehash", t => {
  const { document, editor } = setup(t, '<p>Draft</p><div data-automailhash="v1">stale</div><div data-automailhash="v1">duplicate</div><blockquote><div data-automailhash="v1">quoted</div></blockquote>', { adoptDraft: true });
  editor.update([row]);
  assert.equal(editor.ownBlocks().length, 1);
  assert.equal(document.querySelector("blockquote").textContent, "quoted");
  assert.ok(!document.body.textContent.includes("stale"));
  assert.ok(document.body.textContent.includes(row.hash));
});

test("plain-text drafts recover complete marker ranges across br nodes", t => {
  const { document, editor } = setup(t, `<div>Текст</div><div>С уважением</div>${START}<br>old hash<br>${CREDIT}<br>${END}<br>`, { isPlainText: true, adoptDraft: true });
  editor.update([row]);
  assert.equal(document.body.textContent.split(START).length - 1, 1);
  assert.ok(!document.body.textContent.includes("old hash"));
  assert.ok(document.body.textContent.includes("С уважением"));
  assert.equal(editor.block.textContent, plainBlock([row]));
});

test("plain text recovery leaves incomplete markers and quoted lines intact", t => {
  const { document } = setup(t, `<blockquote>${START}<br>quoted<br>${END}</blockquote><pre>&gt; ${START}\n&gt; old\n&gt; ${END}</pre><p>${START}</p>`);
  const before = document.body.innerHTML;
  removePlainDraftBlocks(document);
  assert.equal(document.body.innerHTML, before);
});

test("invalid hash fails before touching draft or user content", t => {
  const { document, editor } = setup(t, "<p>User text</p>");
  const before = document.body.innerHTML;
  assert.throws(() => editor.update([{ ...row, hash: "bad" }]));
  assert.equal(document.body.innerHTML, before);
});

test("replacing the editor body with a serialized copy does not duplicate the block", async t => {
  const { document, editor } = setup(t, "<p>Text</p>");
  editor.update([row]);
  const clone = document.body.cloneNode(true);
  document.body.replaceChildren(...clone.childNodes);
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal(document.querySelectorAll("[data-automailhash]").length, 1);
  assert.equal(document.body.lastChild, editor.block);
});

const legacyBlock = () => `<div style="border-top:1px solid gray"><div>${TITLE}</div><div>[${row.hash}] - файл.txt</div><div>${CREDIT}</div></div>`;

test("forwarded checksum blocks are adopted and existing duplicates are removed", t => {
  const { document, editor } = setup(t,
    `<p>User text</p><div class="moz-forward-container"><p>Forwarded body</p>${legacyBlock()}</div><div data-automailhash="v1">Duplicate</div>`,
    { adoptDraft: true });
  editor.update([row]);
  assert.equal(document.body.textContent.split(TITLE).length - 1, 1);
  assert.equal(document.body.lastChild, editor.block);
  assert.ok(document.body.textContent.includes("Forwarded body"));
  assert.ok(!document.body.textContent.includes("Duplicate"));
});

test("legacy HTML blocks survive attribute stripping and MIME whitespace changes", t => {
  const html = legacyBlock().replace("Контрольные суммы", "Контрольные\r\n        суммы");
  const { document, editor } = setup(t, `<p>Preserve me</p>${html}`, { adoptDraft: true });
  editor.update([{ ...row, hash: "b".repeat(64) }]);
  assert.equal(document.body.textContent.split(TITLE).length - 1, 1);
  assert.ok(!document.body.textContent.includes(row.hash));
  assert.equal(document.querySelector("p").textContent, "Preserve me");
});

test("legacy recognition leaves ordinary text, partial blocks and quoted history intact", t => {
  const partial = `<div><div>${TITLE}</div><div>User explanation</div><div>${CREDIT}</div></div>`;
  const { document, editor } = setup(t, `<blockquote>${legacyBlock()}</blockquote>${partial}<p>${CREDIT}</p>`, { adoptDraft: true });
  editor.update([row]);
  assert.equal(document.querySelector("blockquote").textContent.includes(row.hash), true);
  assert.ok(document.body.textContent.includes("User explanation"));
  assert.equal(document.querySelector("p").textContent, CREDIT);
});

test("plain markers in an HTML forward are replaced with one current block", t => {
  const { document, editor } = setup(t, `<p>Forward</p><div class="moz-forward-container">${plainBlock([row]).replaceAll("\n", "<br>")}</div>`, { adoptDraft: true });
  editor.update([row]);
  assert.equal(document.body.textContent.split(TITLE).length - 1, 1);
  assert.ok(!document.body.textContent.includes(START));
  assert.equal(document.body.lastChild, editor.block);
});

test("old duplicate blocks disappear if no current attachments remain", t => {
  const { document, editor } = setup(t, `<p>Keep body</p><div class="moz-forward-container">${legacyBlock()}</div>${legacyBlock()}`, { adoptDraft: true });
  editor.update([]);
  assert.ok(!document.body.textContent.includes(TITLE));
  assert.ok(document.body.textContent.includes("Keep body"));
});

for (const [algorithm, length] of Object.entries(ALGORITHMS)) {
  test(`${algorithm}: HTML and plain-text blocks show the selected digest and can be disabled`, t => {
    const digest = { ...row, hash: "b".repeat(length) };
    for (const isPlainText of [false, true]) {
      const { document, editor } = setup(t, "<p>Letter</p>", { isPlainText });
      editor.update([digest], { algorithm });
      assert.ok(editor.block.textContent.includes(checksumTitle(algorithm)));
      assert.ok(editor.block.textContent.includes(`[${digest.hash}] - файл.txt`));
      if (isPlainText) assert.ok(editor.block.textContent.includes(blockStart(algorithm)));
      editor.update([], { algorithm, enabled: false });
      assert.equal(document.body.textContent, "Letter");
    }
  });

  test(`${algorithm}: attribute-stripped forwarded blocks are recognized`, t => {
    const html = `<div class="moz-forward-container"><div><div>${checksumTitle(algorithm)}</div><div>[${"b".repeat(length)}] - old.txt</div><div>${CREDIT}</div></div></div>`;
    const { document, editor } = setup(t, html, { adoptDraft: true });
    editor.update([row]);
    assert.equal(document.body.textContent.split("Контрольные суммы вложений").length - 1, 1);
    assert.ok(!document.body.textContent.includes("old.txt"));
  });
}
