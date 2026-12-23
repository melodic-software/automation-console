import type { CodeqlChecksConfig, PrContractChecksConfig } from "../kernel/index.ts";
import type { Rejection } from "./types.ts";
export declare function parseCodeqlChecksConfig(raw: unknown, rejections: Rejection[]): CodeqlChecksConfig | undefined;
export declare function parsePrContractChecksConfig(raw: unknown, rejections: Rejection[]): PrContractChecksConfig | undefined;
