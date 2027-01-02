#!/usr/bin/env bash
set -euo pipefail

[[ "${CLAUDE_CODE_REMOTE:-}" == true ]] || exit 0

directories="$(MISE_ENV=cloud bash "${BASH_SOURCE[0]%/*}/setup.sh" | paste -sd :)"
echo "export PATH=\"$directories:\$PATH\"" >>"${CLAUDE_ENV_FILE:?}"
