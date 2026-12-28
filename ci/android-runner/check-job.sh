#!/usr/bin/env bash
# Mounted read-only from the supervisor, independent of the job checkout.
set -euo pipefail

# Both debug and release builds must leave resources for other services.
awk '/^MemAvailable:/ {print; available=$2} END {exit available < 5*1024*1024}' /proc/meminfo
df -Pk /home/runner | awk 'NR==2 {print; free=$4} END {exit free < 12*1024*1024}'

[[ "$GITHUB_ACTOR" != 'dependabot[bot]' ]]
if [[ "$GITHUB_WORKFLOW_REF" == niklasonfire/Irris/.github/workflows/release.yml@refs/heads/main ]]; then
  [[ "$GITHUB_EVENT_NAME" == workflow_dispatch ]]
  exit 0
fi
[[ "$GITHUB_WORKFLOW_REF" == niklasonfire/Irris/.github/workflows/android.yml@refs/* ]]
case "$GITHUB_EVENT_NAME" in
  push|workflow_dispatch) ;;
  pull_request)
    /usr/bin/jq -e '
      .pull_request.head.repo.full_name == "niklasonfire/Irris" and
      .pull_request.user.type == "User" and
      (.pull_request.author_association | IN("OWNER", "MEMBER", "COLLABORATOR"))
    ' "$GITHUB_EVENT_PATH" >/dev/null
    ;;
  *) exit 1 ;;
esac
