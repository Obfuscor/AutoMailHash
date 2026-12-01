export const DEFAULT_ALGORITHM = "SHA-256";
export const ALGORITHMS = Object.freeze({
  "SHA-256": 64,
  "SHA-384": 96,
  "SHA-512": 128,
  "SHA-1": 40,
  "MD5": 32,
});

export function validateAlgorithm(algorithm) {
  if (!Object.hasOwn(ALGORITHMS, algorithm)) throw new Error("Неизвестный алгоритм контрольной суммы");
  return algorithm;
}

export function checksumTitle(algorithm = DEFAULT_ALGORITHM) {
  return `Контрольные суммы вложений · ${validateAlgorithm(algorithm)}`;
}

export function blockStart(algorithm = DEFAULT_ALGORITHM) {
  return `[AutoMailHash: ${validateAlgorithm(algorithm)}]`;
}

export const TITLE = checksumTitle();
export const CREDIT = "Контрольные суммы рассчитаны и добавлены плагином AutoMailHash";
export const START = blockStart();
export const END = "[/AutoMailHash]";

export function displayName(name) {
  return String(name ?? "Вложение").replace(/[\r\n\u2028\u2029\u0000]/g, " ");
}

export function checksumLine({ hash, name }, algorithm = DEFAULT_ALGORITHM) {
  validateAlgorithm(algorithm);
  if (typeof hash !== "string" || hash.length !== ALGORITHMS[algorithm] || !/^[a-f0-9]+$/.test(hash)) {
    throw new Error(`Некорректная контрольная сумма ${algorithm}`);
  }
  return `[${hash}] - ${displayName(name)}`;
}

export function plainBlock(rows, algorithm = DEFAULT_ALGORITHM) {
  validateAlgorithm(algorithm);
  if (!rows.length) return "";
  return [blockStart(algorithm), checksumTitle(algorithm), "", ...rows.map(row => checksumLine(row, algorithm)), "", CREDIT, END].join("\n");
}
