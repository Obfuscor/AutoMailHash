import { hashFile } from "./hash.js";

self.onmessage = async ({ data: { file, algorithm } }) => {
  try {
    self.postMessage({ hash: await hashFile(file, undefined, algorithm) });
  } catch (error) {
    self.postMessage({ error: error.message || String(error) });
  }
};
