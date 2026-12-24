import { closeSync, openSync, readSync, statSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

import { isPlainObject } from "../../shared/guards.ts";

const TAIL_READ_CHUNK_BYTES = 64 * 1024;
export const MAX_TAIL_LINE_CHARS = 256 * 1024;

export interface JsonlFileTailer {
  readonly poll: (broadcast: boolean) => void;
}

export function createJsonlFileTailer(
  filePath: string | undefined,
  onRecord: (record: Record<string, unknown>, broadcast: boolean) => void,
): JsonlFileTailer {
  let fileOffset = 0;
  let fileIdentity: string | null = null;
  let partialLine = "";
  let discardingOversizedLine = false;
  let decoder = new StringDecoder("utf8");

  const processCompleteLine = (rawLine: string, broadcast: boolean): void => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (isPlainObject(parsed)) onRecord(parsed, broadcast);
    } catch {
      void 0;
    }
  };

  const appendToLine = (segment: string): void => {
    if (partialLine.length + segment.length > MAX_TAIL_LINE_CHARS) discardingOversizedLine = true;
    partialLine = discardingOversizedLine ? "" : partialLine + segment;
  };

  const ingestLines = (text: string, broadcast: boolean): void => {
    let start = 0;
    let nlIdx = text.indexOf("\n");
    while (nlIdx !== -1) {
      appendToLine(text.slice(start, nlIdx));
      processCompleteLine(partialLine, broadcast);
      partialLine = "";
      discardingOversizedLine = false;
      start = nlIdx + 1;
      nlIdx = text.indexOf("\n", start);
    }
    appendToLine(text.slice(start));
  };

  const readRange = (
    targetPath: string,
    startOffset: number,
    endOffset: number,
    broadcast: boolean,
  ): void => {
    let fd: number | null = null;
    try {
      fd = openSync(targetPath, "r");
      let cursor = startOffset;
      const buf = Buffer.allocUnsafe(TAIL_READ_CHUNK_BYTES);
      while (cursor < endOffset) {
        const toRead = Math.min(TAIL_READ_CHUNK_BYTES, endOffset - cursor);
        const bytesRead = readSync(fd, buf, 0, toRead, cursor);
        if (bytesRead <= 0) break;
        cursor += bytesRead;
        ingestLines(decoder.write(buf.subarray(0, bytesRead)), broadcast);
      }
      fileOffset = cursor;
    } catch {
      void 0;
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          void 0;
        }
      }
    }
  };

  const poll = (broadcast: boolean): void => {
    if (!filePath) return;
    let size = 0;
    let nextIdentity = "";
    try {
      const st = statSync(filePath, { bigint: true });
      size = Number(st.size);
      nextIdentity = `${st.dev}:${st.ino}`;
    } catch {
      return;
    }
    if ((fileIdentity !== null && fileIdentity !== nextIdentity) || size < fileOffset) {
      fileOffset = 0;
      partialLine = "";
      discardingOversizedLine = false;
      decoder = new StringDecoder("utf8");
    }
    fileIdentity = nextIdentity;
    if (size > fileOffset) {
      readRange(filePath, fileOffset, size, broadcast);
    }
  };

  return Object.freeze({ poll });
}
