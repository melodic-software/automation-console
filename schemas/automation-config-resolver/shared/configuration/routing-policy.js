export function activeBreaker(provider, switches) {
    switch (provider) {
        case "anthropic":
            return switches.anthropicProviderDisabled ? "ANTHROPIC_PROVIDER_DISABLED" : undefined;
        default:
            return undefined;
    }
}
