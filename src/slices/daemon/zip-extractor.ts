import { inflateRawSync } from "node:zlib";

import { isPlainObject, tryParseJson } from "../../shared/guards.ts";

export { normalizeArtifactRecord } from "./artifact-normalizer.ts";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;

const EOCD_MIN_SIZE = 22;
const MAX_EOCD_COMMENT_BYTES = 65_535;
const CENTRAL_DIR_FIXED_SIZE = 46;
const LOCAL_HEADER_FIXED_SIZE = 30;

const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;

const MAX_ZIP_ENTRIES = 64;
const MAX_CENTRAL_DIR_RECORDS = 512;
const MAX_ZIP_ARCHIVE_BYTES = 10 * 1024 * 1024;
const MAX_ENTRY_UNCOMPRESSED_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 8 * 1024 * 1024;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });

export interface ExtractedZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
}

export interface ExtractZipOptions {
  readonly maxEntries?: number;
  readonly maxEntryBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxArchiveBytes?: number;
}

function readUint16LE(buf: Uint8Array, offset: number): number {
  return (buf[offset] ?? 0) | ((buf[offset + 1] ?? 0) << 8);
}

function readUint32LE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] ?? 0) |
      ((buf[offset + 1] ?? 0) << 8) |
      ((buf[offset + 2] ?? 0) << 16) |
      ((buf[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function findEndOfCentralDirectory(buf: Uint8Array): number {
  if (buf.length < EOCD_MIN_SIZE) return -1;
  const minOffset = Math.max(0, buf.length - EOCD_MIN_SIZE - MAX_EOCD_COMMENT_BYTES);
  for (let i = buf.length - EOCD_MIN_SIZE; i >= minOffset; i -= 1) {
    if (readUint32LE(buf, i) === EOCD_SIGNATURE) {
      const commentLen = readUint16LE(buf, i + 20);
      if (i + EOCD_MIN_SIZE + commentLen === buf.length) {
        return i;
      }
    }
  }
  return -1;
}

interface ZipLimits {
  readonly maxEntries: number;
  readonly maxEntryBytes: number;
  readonly maxTotalBytes: number;
  readonly maxArchiveBytes: number;
}

function resolveZipLimits(options: ExtractZipOptions): ZipLimits {
  const maxEntryBytes = Math.max(1, options.maxEntryBytes ?? MAX_ENTRY_UNCOMPRESSED_BYTES);
  return {
    maxEntries: Math.max(1, options.maxEntries ?? MAX_ZIP_ENTRIES),
    maxEntryBytes,
    maxTotalBytes: Math.max(maxEntryBytes, options.maxTotalBytes ?? MAX_TOTAL_UNCOMPRESSED_BYTES),
    maxArchiveBytes: Math.max(1, options.maxArchiveBytes ?? MAX_ZIP_ARCHIVE_BYTES),
  };
}

interface CentralDirectory {
  readonly entryCount: number;
  readonly start: number;
  readonly end: number;
}

function readCentralDirectory(buf: Uint8Array, maxScannedEntries: number): CentralDirectory {
  const eocdOffset = findEndOfCentralDirectory(buf);
  if (eocdOffset < 0) {
    throw new Error("Invalid ZIP archive: End-of-Central-Directory not found");
  }
  const entryCount = readUint16LE(buf, eocdOffset + 10);
  if (entryCount > maxScannedEntries) {
    throw new Error(
      `Invalid ZIP archive: entry count ${entryCount} exceeds maximum ${maxScannedEntries}`,
    );
  }
  const start = readUint32LE(buf, eocdOffset + 16);
  const end = start + readUint32LE(buf, eocdOffset + 12);
  if (end > eocdOffset) {
    throw new Error("Invalid ZIP archive: Central Directory out of bounds");
  }
  return { entryCount, start, end };
}

interface CentralDirectoryRecord {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

function* centralDirectoryRecords(
  buf: Uint8Array,
  directory: CentralDirectory,
): Generator<CentralDirectoryRecord> {
  let cursor = directory.start;
  for (let i = 0; i < directory.entryCount; i += 1) {
    const nameStart = cursor + CENTRAL_DIR_FIXED_SIZE;
    if (nameStart > directory.end) return;
    if (readUint32LE(buf, cursor) !== CENTRAL_DIR_SIGNATURE) {
      throw new Error("Invalid ZIP archive: corrupt Central Directory header");
    }
    const nameEnd = nameStart + readUint16LE(buf, cursor + 28);
    if (nameEnd > buf.length) return;
    yield {
      name: UTF8_DECODER.decode(buf.subarray(nameStart, nameEnd)),
      method: readUint16LE(buf, cursor + 10),
      compressedSize: readUint32LE(buf, cursor + 20),
      uncompressedSize: readUint32LE(buf, cursor + 24),
      localHeaderOffset: readUint32LE(buf, cursor + 42),
    };
    cursor = nameEnd + readUint16LE(buf, cursor + 30) + readUint16LE(buf, cursor + 32);
  }
}

function isReadableFile({ name, method }: CentralDirectoryRecord): boolean {
  const isFile = name !== "" && !name.endsWith("/");
  return isFile && (method === METHOD_STORED || method === METHOD_DEFLATED);
}

interface PayloadClaims {
  readonly localOffsets: Set<number>;
  readonly ranges: [number, number][];
}

function claimPayload(
  buf: Uint8Array,
  record: CentralDirectoryRecord,
  directory: CentralDirectory,
  claims: PayloadClaims,
): Uint8Array {
  const { localHeaderOffset } = record;
  if (localHeaderOffset + LOCAL_HEADER_FIXED_SIZE > directory.start) {
    throw new Error("Invalid ZIP archive: Local File Header out of bounds");
  }
  if (claims.localOffsets.has(localHeaderOffset)) {
    throw new Error(`Invalid ZIP archive: duplicate Local File Header offset ${localHeaderOffset}`);
  }
  claims.localOffsets.add(localHeaderOffset);
  if (readUint32LE(buf, localHeaderOffset) !== LOCAL_FILE_SIGNATURE) {
    throw new Error("Invalid ZIP archive: corrupt Local File Header");
  }

  const localNameLen = readUint16LE(buf, localHeaderOffset + 26);
  const localExtraLen = readUint16LE(buf, localHeaderOffset + 28);
  const dataStart = localHeaderOffset + LOCAL_HEADER_FIXED_SIZE + localNameLen + localExtraLen;
  const dataEnd = dataStart + record.compressedSize;
  if (dataEnd > directory.start) {
    throw new Error("Invalid ZIP archive: compressed payload out of bounds");
  }
  if (claims.ranges.some(([start, end]) => localHeaderOffset < end && dataEnd > start)) {
    throw new Error("Invalid ZIP archive: overlapping entry ranges");
  }
  claims.ranges.push([localHeaderOffset, dataEnd]);
  return buf.subarray(dataStart, dataEnd);
}

function inflateWithin(compressed: Uint8Array, maxOutputLength: number): Uint8Array | null {
  try {
    const inflated = inflateRawSync(compressed, { maxOutputLength });
    return new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
  } catch {
    return null;
  }
}

interface ExtractionProgress {
  readonly entries: ExtractedZipEntry[];
  uncompressedBytes: number;
  decompressionWork: number;
}

function extractPayload(
  record: CentralDirectoryRecord,
  payload: Uint8Array,
  limits: ZipLimits,
  progress: ExtractionProgress,
): "within-budget" | "budget-spent" {
  const { maxEntryBytes, maxTotalBytes } = limits;
  const isStored = record.method === METHOD_STORED;
  if (isStored && payload.byteLength > maxEntryBytes) return "within-budget";

  const data = isStored ? payload.slice() : inflateWithin(payload, maxEntryBytes);
  if (data === null) {
    progress.decompressionWork += maxEntryBytes;
    return progress.decompressionWork >= maxTotalBytes ? "budget-spent" : "within-budget";
  }
  progress.decompressionWork += data.byteLength;
  if (progress.decompressionWork > maxTotalBytes) return "budget-spent";
  if (progress.uncompressedBytes + data.byteLength <= maxTotalBytes) {
    progress.uncompressedBytes += data.byteLength;
    progress.entries.push(Object.freeze({ name: record.name, data }));
  }
  return "within-budget";
}

export function extractZipEntries(
  zipBytes: Uint8Array,
  options: ExtractZipOptions = {},
): readonly ExtractedZipEntry[] {
  const limits = resolveZipLimits(options);
  const { maxEntries, maxEntryBytes, maxTotalBytes, maxArchiveBytes } = limits;
  if (zipBytes.byteLength > maxArchiveBytes) {
    throw new Error(
      `Invalid ZIP archive: size ${zipBytes.byteLength} exceeds maximum ${maxArchiveBytes} bytes`,
    );
  }
  const directory = readCentralDirectory(
    zipBytes,
    Math.max(maxEntries * 4, MAX_CENTRAL_DIR_RECORDS),
  );
  const claims: PayloadClaims = { localOffsets: new Set(), ranges: [] };
  const progress: ExtractionProgress = { entries: [], uncompressedBytes: 0, decompressionWork: 0 };

  for (const record of centralDirectoryRecords(zipBytes, directory)) {
    const { uncompressedSize } = record;
    if (!isReadableFile(record) || uncompressedSize > maxEntryBytes) continue;
    if (progress.uncompressedBytes + uncompressedSize > maxTotalBytes) continue;
    const payload = claimPayload(zipBytes, record, directory, claims);
    if (extractPayload(record, payload, limits, progress) === "budget-spent") break;
    if (progress.entries.length >= maxEntries) break;
  }
  return Object.freeze(progress.entries);
}

export function parseJsonlText(text: string, onBrokenLine?: () => void): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const rawLine of text.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const parsed = tryParseJson(trimmed);
    if (parsed.ok && isPlainObject(parsed.value)) out.push(parsed.value);
    else onBrokenLine?.();
  }
  return out;
}
