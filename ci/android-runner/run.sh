#!/usr/bin/env bash
# Run on the supervisor. Read one short-lived registration token from stdin.
set -euo pipefail

sdk=${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK on the host}
hook=$(realpath "$(dirname "$0")/check-job.sh")
test "$(stat -c %a "$hook")" = 755 || { echo "Install check-job.sh with mode 0755" >&2; exit 1; }
network=$(docker run --rm -d --name irris-android-egress --network irris-android \
  --cap-drop=ALL --cap-add=NET_ADMIN --security-opt=no-new-privileges \
  --sysctl net.ipv6.conf.all.disable_ipv6=1 --memory=32m --pids-limit=16 irris-android-network)
trap 'docker stop --time 2 "$network" >/dev/null' EXIT
for _ in {1..20}; do
  if docker exec "$network" test -f /tmp/ready; then break; fi
  sleep 0.25
done
docker exec "$network" test -f /tmp/ready
docker run --rm --init -i --name irris-android-ci --network "container:$network" \
  --memory=5g --memory-swap=6g --cpus=2 --pids-limit=512 \
  --cap-drop=ALL --security-opt=no-new-privileges \
  --env ACTIONS_RUNNER_PRINT_LOG_TO_STDOUT=0 \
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
    curl --silent --show-error --fail --max-time 20 https://github.com/robots.txt >/dev/null
    printf "%s\n" "org.gradle.jvmargs=-Xmx1280m -XX:ActiveProcessorCount=2 -Dfile.encoding=UTF-8" \
      "org.gradle.workers.max=1" "org.gradle.parallel=false" "org.gradle.daemon=false" \
      "kotlin.compiler.execution.strategy=in-process" > "$HOME/.gradle/gradle.properties"
    printf "%s\n" "[profile.dev]" "opt-level = 0" "[profile.dev.package.\"*\"]" "opt-level = 0" > "$HOME/.cargo/config.toml"
    read -r token
    ./config.sh --unattended --ephemeral --disableupdate \
      --url https://github.com/niklasonfire/Irris --token "$token" \
      --name "avb-1-$HOSTNAME" --labels avb-1,irris-android
    unset token
    exec ./run.sh
  '
