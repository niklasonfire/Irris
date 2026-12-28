#!/usr/bin/env bash
# Install outside any checkout on a trusted machine with gh and SSH access.
set -euo pipefail

repo=repos/niklasonfire/Irris
policy=$(gh api "$repo/actions/permissions/fork-pr-contributor-approval" --jq .approval_policy)
[[ "$policy" == all_external_contributors ]] || {
  echo "Refusing to register without mandatory external contributor approval." >&2
  exit 1
}
# The SSH target never needs a PAT. Each registration is consumed by one job.
gh api --method POST "$repo/actions/runners/registration-token" --jq .token |
  ssh -o StrictHostKeyChecking=yes -o BatchMode=yes -o ServerAliveInterval=30 avb-1 \
    'cd "$HOME/.local/share/irris-ci" && ANDROID_HOME="$HOME/sdks/android-sdk" ./run.sh'
