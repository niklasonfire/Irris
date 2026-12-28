#!/usr/bin/env bash
# Run on the supervisor. Read one short-lived registration token from stdin.
set -euo pipefail

sdk=${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK on the host}
hook=$(realpath "$(dirname "$0")/check-job.sh")
exec docker run --rm --init -i --name irris-android-ci \
  --memory=5g --memory-swap=6g --cpus=2 --pids-limit=512 \
  --cap-drop=ALL --security-opt=no-new-privileges \
  --env ACTIONS_RUNNER_HOOK_JOB_STARTED=/opt/check-job.sh \
  --mount "type=bind,src=$hook,dst=/opt/check-job.sh,readonly" \
  --mount "type=bind,src=$sdk,dst=/opt/android-sdk,readonly" \
  --volume irris-ci-npm:/home/runner/.npm \
  --volume irris-ci-registry:/home/runner/.cargo/registry \
  --volume irris-ci-git:/home/runner/.cargo/git \
  --volume irris-ci-gradle:/home/runner/.gradle \
  irris-android-runner bash -euc '
    test -r "$ANDROID_HOME/platforms/android-36/android.jar"
    test -x "$ANDROID_HOME/build-tools/36.0.0/aapt2"
    test -x "$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin/clang"
    read -r token
    ./config.sh --unattended --ephemeral --disableupdate \
      --url https://github.com/niklasonfire/Irris --token "$token" \
      --name "avb-1-$HOSTNAME" --labels avb-1,irris-android
    unset token
    exec ./run.sh
  '
