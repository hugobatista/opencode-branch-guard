#!/usr/bin/env bash
set -euo pipefail

tag="${1:?usage: host-sdk.sh <opencode-tag>}"
version="${tag#v}"

packages=()
for pkg in @opencode/plugin @opencode/theme @opencode/client; do
  if jq -e --arg pkg "$pkg" '.devDependencies[$pkg] // .dependencies[$pkg]' package.json >/dev/null; then
    packages+=("$pkg@$version")
  fi
done

if ((${#packages[@]} > 0)); then
  bun add --no-save --exact "${packages[@]}"
fi
