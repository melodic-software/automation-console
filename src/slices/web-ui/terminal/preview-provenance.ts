import { isPlainObject } from "../terminal-shared.ts";
import botPins from "./preview-bots.json" with { type: "json" };

const TRUSTED_BOTS = new Map(Object.entries(botPins));
const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const BOT_SUFFIX = "[bot]";

export interface PreviewSource {
  readonly body: string;
  readonly author?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly trusted: boolean;
}

export function isTrustedAttachmentActor(actor: unknown): boolean {
  if (!isPlainObject(actor) || typeof actor.login !== "string") return false;
  if (actor.type !== undefined && actor.type !== "Bot") return false;
  const pin = TRUSTED_BOTS.get(actor.login.toLowerCase());
  if (pin === undefined) return false;
  if (actor.id === undefined) return true;
  if (typeof actor.id !== "number" || !Number.isSafeInteger(actor.id) || actor.id <= 0)
    return false;
  return pin === null || actor.id === pin;
}

export function isTrustedPreviewAuthor(meta: {
  readonly author?: string | undefined;
  readonly authorIsBot?: boolean | undefined;
  readonly authorAssociation?: string | undefined;
}): boolean {
  const login = (meta.author ?? "").trim().toLowerCase();
  if (TRUSTED_BOTS.has(login)) return true;
  if (meta.authorIsBot && TRUSTED_BOTS.has(`${login}${BOT_SUFFIX}`)) return true;
  return TRUSTED_ASSOCIATIONS.has((meta.authorAssociation ?? "").trim().toUpperCase());
}
