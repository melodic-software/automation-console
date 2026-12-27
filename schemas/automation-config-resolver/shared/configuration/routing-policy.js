const PROVIDER_BREAKERS = Object.freeze({
    anthropic: {
        envVar: "ANTHROPIC_PROVIDER_DISABLED",
        isDisabled: (switches) => switches.anthropicProviderDisabled,
    },
    openai: {
        envVar: "OPENAI_PROVIDER_DISABLED",
        isDisabled: (switches) => switches.openaiProviderDisabled,
    },
});
export function activeBreaker(provider, switches) {
    const binding = PROVIDER_BREAKERS[provider.trim().toLowerCase()];
    if (binding === undefined || !binding.isDisabled(switches)) {
        return undefined;
    }
    return binding.envVar;
}
