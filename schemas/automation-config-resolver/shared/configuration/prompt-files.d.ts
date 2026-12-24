export declare const SECTIONED_PROMPT_STAGES: readonly ["code-review", "security-review", "merge-risk-classifier"];
export type SectionedPromptStage = (typeof SECTIONED_PROMPT_STAGES)[number];
export declare function promptOverridePath(stage: SectionedPromptStage): string;
export declare function stagedPromptPath(stage: SectionedPromptStage): string;
