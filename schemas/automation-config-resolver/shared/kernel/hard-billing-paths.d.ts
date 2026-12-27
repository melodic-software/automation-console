export interface PathTokenSpec {
    readonly base: string;
    readonly suffix?: string;
    readonly mixedCases?: readonly string[];
    readonly negativeLookbehind?: string;
}
export interface PathMatcher {
    readonly test: (filename: string) => boolean;
}
export interface PathMatcherRule {
    readonly id: string;
    readonly include: readonly RegExp[];
    readonly requireAll?: readonly RegExp[] | undefined;
    readonly exclude?: readonly RegExp[] | undefined;
}
export declare function createPathMatcher(rules: readonly PathMatcherRule[]): PathMatcher;
export declare function compilePathTokenPattern(tokens: readonly PathTokenSpec[], extraBranches?: readonly string[]): RegExp;
export declare const HARD_BILLING_INFRA_RULES: readonly PathMatcherRule[];
export declare function isHardBillingInfraPath(filename: string): boolean;
