import { sha256, sha384, sha512 } from "@noble/hashes/sha2.js";
import { sha1, md5 } from "@noble/hashes/legacy.js";
import { DEFAULT_ALGORITHM, validateAlgorithm } from "./model.js";

const implementations = { "SHA-256": sha256, "SHA-384": sha384, "SHA-512": sha512, "SHA-1": sha1, "MD5": md5 };

// Bounded memory even for large attachments. Called inside a dedicated worker.
export async function hashFile(file, chunkSize = 1024 * 1024, algorithm = DEFAULT_ALGORITHM) {
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1) throw new Error("Invalid chunk size");
  const hash = implementations[validateAlgorithm(algorithm)].create();
  try {
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      hash.update(new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer()));
    }
    return Array.from(hash.digest(), byte => byte.toString(16).padStart(2, "0")).join("");
  } finally {
    hash.destroy();
  }
}
