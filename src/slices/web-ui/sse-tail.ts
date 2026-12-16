/**
 * Bounded incremental JSONL file tailer for `sse-events.ts`.
 */

import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

const TAIL_READ_CHUNK_BYTES = 64 * 1024;
export const MAX_TAIL_LINE_CHARS = 256 * 1024;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export interface JsonlFileTailer {
  readonly poll: (broadcast: boolean) => void;
}

/**
 * Create an incremental JSONL tailer that tracks byte offset, handles truncation/rotation,
 * bounds incomplete trailing lines, and forwards parsed objects to `onRecord`.
 */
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

  const ingestLines = (text: string, broadcast: boolean): void => {
    let start = 0;
    while (start < text.length) {
      const nlIdx = text.indexOf("\n", start);
      if (nlIdx === -1) {
        if (!discardingOversizedLine) {
          const tail = start === 0 ? text : text.slice(start);
          if (partialLine.length + tail.length > MAX_TAIL_LINE_CHARS) {
            partialLine = "";
            discardingOversizedLine = true;
          } else {
            partialLine += tail;
          }
        }
        return;
      }

      if (discardingOversizedLine) {
        discardingOversizedLine = false;
        partialLine = "";
      } else {
        const segment = text.slice(start, nlIdx);
        if (partialLine.length + segment.length <= MAX_TAIL_LINE_CHARS) {
          processCompleteLine(partialLine + segment, broadcast);
        }
        partialLine = "";
      }
      start = nlIdx + 1;
    }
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
    if (!filePath || !existsSync(filePath)) return;
    let size = 0;
    let nextIdentity = "";
    try {
      const st = statSync(filePath, { bigint: true });
      size = Number(st.size);
      nextIdentity = `${st.dev}:${st.ino}`;
    } catch {
      return;
    }
    if (
      (fileIdentity !== null && fileIdentity !== nextIdentity) ||
      size < fileOffset
    ) {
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
