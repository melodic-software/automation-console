import { findHubDefinition, HUB_MANIFEST } from "./hub-manifest.ts";
import { ACCENT_TOKENS } from "./styles/index.ts";
import { HUB_LABELS } from "./ui-primitives.ts";

/** Accent palette registry, hub display labels, and canonical 4-view hub registry. */
export {
  ACCENT_TOKENS as ACCENT_REGISTRY,
  findHubDefinition,
  HUB_LABELS,
  HUB_MANIFEST as HUB_REGISTRY,
};
