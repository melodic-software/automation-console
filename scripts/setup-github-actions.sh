#!/usr/bin/env bash
set -euo pipefail

MISE_ENV=cloud bash "${BASH_SOURCE[0]%/*}/setup.sh" --only tools >>"${GITHUB_PATH:?}"
