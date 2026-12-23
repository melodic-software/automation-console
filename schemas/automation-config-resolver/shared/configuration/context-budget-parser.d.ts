import type { ExactContextBudget } from "../kernel/index.ts";
import type { Rejection } from "./types.ts";
export declare function parseContextBudgets(raw: unknown, rejections: Rejection[]): Readonly<Record<string, ExactContextBudget>>;
