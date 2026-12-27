import { type PathMatcher, type PathMatcherRule } from "./hard-billing-paths.ts";
export declare const SECURITY_PATH_PATTERN: RegExp;
export declare const NEVER_SKIP_SPEC_PATTERNS: readonly RegExp[];
export declare const ROUTINE_PATH_MATCHER_RULES: readonly PathMatcherRule[];
export declare const ROUTINE_PATH_MATCHER: PathMatcher;
export declare function isRoutineDocOrTestPath(filename: string, matcher?: PathMatcher): boolean;
