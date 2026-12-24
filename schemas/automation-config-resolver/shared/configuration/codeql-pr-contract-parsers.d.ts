import type { CodeqlChecksConfig, PrContractChecksConfig } from "../kernel/index.ts";
import type { Rejection } from "./types.ts";
export declare const parseCodeqlChecksConfig: (raw: unknown, rejections: Rejection[]) => CodeqlChecksConfig | undefined;
export declare const parsePrContractChecksConfig: (raw: unknown, rejections: Rejection[]) => PrContractChecksConfig | undefined;
