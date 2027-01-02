#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

version=2026.12.18
case "$(uname -sm)" in
  "Linux x86_64") platform=linux-x64 sha256=a893a2fe6f59886986587b6aaa982cd0d7f978eba68b30a5e0959ad564183438 ;;
  "Linux aarch64") platform=linux-arm64 sha256=e8588cfda7830a6970146e1de6d23dd4d8f5d8ad03c29555df485cec5ab64c67 ;;
  *)
    echo "scripts/setup.sh supports Linux on x64 and arm64. Fix: on another system, install mise and run \"mise bootstrap\"." >&2
    exit 1
    ;;
esac

root="${XDG_CACHE_HOME:-$HOME/.cache}/repository-setup"
mise="$root/mise-$version/mise"
if ! sha256sum --check <<<"$sha256  $mise" &>/dev/null; then
  mkdir -p "${mise%/*}"
  download="$(mktemp "$mise.XXXXXX")"
  trap 'rm -f "$download"' EXIT
  curl --fail --silent --show-error --location --proto '=https' --retry 3 --output "$download" \
    "https://github.com/jdx/mise/releases/download/v$version/mise-v$version-$platform"
  sha256sum --check --quiet <<<"$sha256  $download" >&2
  chmod 755 "$download"
  mv "$download" "$mise"
fi

export MISE_DATA_DIR="$root/data" MISE_CONFIG_DIR="$root/config"
export MISE_CACHE_DIR="$root/cache" MISE_STATE_DIR="$root/state"
export MISE_TRUSTED_CONFIG_PATHS="$PWD" MISE_CEILING_PATHS="${PWD%/*}"
"$mise" bootstrap --yes --locked "$@" >&2
echo "${mise%/*}"
"$mise" bin-paths
