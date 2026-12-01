import { ALGORITHMS, DEFAULT_ALGORITHM, CREDIT, END, plainBlock, checksumLine, checksumTitle, validateAlgorithm } from "./model.js";

const SELECTOR = '[data-automailhash="v1"]';
const QUOTE = 'blockquote, .moz-signature';

function isQuoted(node, includeForwarded = false) {
  const element = node.nodeType === 1 ? node : node.parentElement;
  return Boolean(element?.closest(QUOTE) || (!includeForwarded && element?.closest(".moz-forward-container")));
}

const normalizedText = node => node.textContent.replace(/\s+/g, " ").trim();

// Mail services may remove custom data-* attributes. Recognize only the exact
// generated structure: heading, checksum rows, credit, with no other body text.
function isLegacyHtmlBlock(element) {
  const children = [...element.children];
  if (children.length < 3) return false;
  const algorithm = Object.keys(ALGORITHMS).find(algorithm => normalizedText(children[0]) === checksumTitle(algorithm));
  return Boolean(algorithm) &&
    [...element.childNodes].every(node => node.nodeType !== 3 || !node.data.trim()) &&
    normalizedText(children.at(-1)) === CREDIT &&
    children.slice(1, -1).every(node => new RegExp(`^\\[[a-f0-9]{${ALGORITHMS[algorithm]}}\\] - .+$`).test(normalizedText(node)));
}

function existingBlocks(document, includeForwarded = false) {
  return [...document.querySelectorAll(`${SELECTOR}, div, section, pre`)]
    .filter(node => !isQuoted(node, includeForwarded) && (node.matches(SELECTOR) || isLegacyHtmlBlock(node)));
}

// Plain-text drafts lose HTML attributes. Recover only complete, unquoted markers.
export function removePlainDraftBlocks(document, { includeForwarded = false } = {}) {
  const walker = document.createTreeWalker(document.body, 4);
  const ranges = [];
  let start = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (isQuoted(node, includeForwarded)) continue;
    const pattern = /\[AutoMailHash: (?:SHA-256|SHA-384|SHA-512|SHA-1|MD5)\]|\[\/AutoMailHash\]/g;
    for (const match of node.data.matchAll(pattern)) {
      const before = node.data.slice(0, match.index).split("\n").at(-1);
      const after = node.data.slice(match.index + match[0].length).split("\n")[0];
      if (before.trim() || after.trim()) continue;
      if (match[0] !== END) start = { node, offset: match.index };
      else if (start) {
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(node, match.index + END.length);
        ranges.push(range);
        start = null;
      }
    }
  }
  for (const range of ranges.reverse()) range.deleteContents();
}

export class EditorBlock {
  constructor(document, { isPlainText = false, adoptDraft = false } = {}) {
    this.document = document;
    this.isPlainText = isPlainText;
    this.rows = [];
    this.algorithm = DEFAULT_ALGORITHM;
    this.key = "";
    this.block = null;
    this.owner = Array.from(document.defaultView.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
    this.timer = null;
    this.initialized = false;
    this.adoptDraft = adoptDraft;
    this.observer = new document.defaultView.MutationObserver(() => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.repair(), 120);
    });
    this.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  ownBlocks() {
    return [...this.document.querySelectorAll(SELECTOR)].filter(node => !isQuoted(node));
  }

  update(rows, { algorithm = DEFAULT_ALGORITHM, enabled = true } = {}) {
    // Validate before modifying any existing body content.
    validateAlgorithm(algorithm);
    rows.forEach(row => checksumLine(row, algorithm));
    this.algorithm = algorithm;
    this.rows = enabled ? rows.map(row => ({ ...row })) : [];
    if (!this.initialized) {
      this.initialized = true;
      if (this.adoptDraft) {
        // A reopened draft/edit-as-new loses the original "forward" compose type.
        // Include forwarded containers here as well; actual reply quotes stay protected.
        const blocks = existingBlocks(this.document, true);
        this.block = blocks[0] || null;
        for (const duplicate of blocks.slice(1)) duplicate.remove();
        removePlainDraftBlocks(this.document, { includeForwarded: true });
      }
    }
    this.repair();
  }

  repair() {
    if (!this.initialized) return;
    this.observer.disconnect();
    try {
      // Body replacement (e.g. inserting a template) may clone our serialized block.
      // Reuse that clone instead of appending a second copy of the old DOM node.
      const clones = this.ownBlocks().filter(node => node.getAttribute("data-automailhash-owner") === this.owner);
      if (clones.length) {
        this.block = clones[0];
        for (const duplicate of clones.slice(1)) duplicate.remove();
      } else if (this.block && !this.block.isConnected && this.adoptDraft) {
        const recovered = existingBlocks(this.document, true);
        if (recovered.length) {
          this.block = recovered[0];
          for (const duplicate of recovered.slice(1)) duplicate.remove();
        }
      }
      if (!this.rows.length) {
        this.block?.remove();
        this.block = null;
        this.key = "";
        return;
      }
      const document = this.document;
      const selection = document.getSelection();
      const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : [];
      const scroll = [document.defaultView.scrollX, document.defaultView.scrollY];
      const key = JSON.stringify([this.algorithm, this.rows]);
      if (!this.block) {
        this.block = document.createElement(this.isPlainText ? "pre" : "div");
      }
      this.block.setAttribute("contenteditable", "false");
      this.block.setAttribute("data-automailhash", "v1");
      this.block.setAttribute("data-automailhash-owner", this.owner);
      if (key !== this.key || this.block.textContent !== this.expectedText) {
        this.block.replaceChildren();
        if (this.isPlainText) {
          this.block.textContent = plainBlock(this.rows, this.algorithm);
          this.block.style.cssText = "white-space:pre-wrap;font:inherit;margin-top:1em";
        } else {
          this.block.style.cssText = "margin-top:24px;padding-top:12px;border-top:1px solid #b8bec8;font-size:12px;color:#48515e";
          const title = document.createElement("div");
          title.textContent = checksumTitle(this.algorithm);
          title.style.cssText = "font-weight:bold;margin-bottom:8px";
          this.block.append(title);
          for (const row of this.rows) {
            const line = document.createElement("div");
            line.textContent = checksumLine(row, this.algorithm);
            line.style.cssText = "font-family:monospace;white-space:pre-wrap;overflow-wrap:anywhere";
            this.block.append(line);
          }
          const credit = document.createElement("div");
          credit.textContent = CREDIT;
          credit.style.cssText = "font-size:10px;color:#737b86;margin-top:10px";
          this.block.append(credit);
        }
        this.key = key;
        this.expectedText = this.block.textContent;
      }
      if (document.body.lastChild !== this.block) document.body.append(this.block);
      // DOM updates leave the user's text nodes intact; preserve their selection.
      if (selection && ranges.length && ranges.every(range => range.startContainer.isConnected && range.endContainer.isConnected)) {
        selection.removeAllRanges();
        for (const range of ranges) selection.addRange(range);
      }
      if (document.defaultView.scrollX !== scroll[0] || document.defaultView.scrollY !== scroll[1]) {
        document.defaultView.scrollTo(...scroll);
      }
    } finally {
      this.observer.observe(this.document.body, { childList: true, subtree: true, characterData: true });
    }
  }

  destroy() {
    clearTimeout(this.timer);
    this.observer.disconnect();
  }
}
