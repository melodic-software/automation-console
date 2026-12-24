export const SECTIONED_PROMPT_STAGES = Object.freeze([
    "code-review",
    "security-review",
    "merge-risk-classifier",
]);
export function promptOverridePath(stage) {
    return `docs/review/${stage}.md`;
}
export function stagedPromptPath(stage) {
    return `.automation-context/review-prompt-${stage}.md`;
}
