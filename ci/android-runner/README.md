# Android CI on avb-1

[Android CI](../../.github/workflows/android.yml) handles branch pushes, trusted pull requests and manual runs. One GitHub check shows the individual npm checks, Tauri build and APK verification. Tauri builds the web app before Gradle runs. The seven-day artifact contains a debug APK signed with the disposable Android debug key. Use a test device without an existing Irris installation. A different signing key prevents an in-place update.

## Trust boundary

Before registering any runner, restrict write access and branch creation to trusted maintainers. In **Settings → Actions → General**, set the [fork policy](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository#controlling-changes-from-forks-to-workflows-in-public-repositories) for the current visibility.

- Public repository — **Require approval for all external contributors**. Never approve a fork workflow on this runner. Check this setting again after any visibility change.
- Private repository — disable **Run workflows from fork pull requests**.

Review changes to CI, build scripts and dependency pins. Do not copy unreviewed contributions to local branches on GitHub. Stop the runner before changing these policies.

The workflow checks the repository, PR origin and author, skips Dependabot, requests read-only contents and discards checkout credentials. A PR can change its own workflow or add another one. The supervisor mounts a read-only [job start hook](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/run-scripts) that independently checks the workflow path, event and PR origin before any job steps. Keep the hook on the supervisor outside the checkout used by jobs. The repository settings and host isolation are essential. See [GitHub's self-hosted runner security guidance](https://docs.github.com/en/actions/reference/security/secure-use#hardening-for-self-hosted-runners).

Use a dedicated Linux x86-64 Docker host or guest on avb-1. Block container access to host services, metadata endpoints and private networks at the firewall. Allow outbound HTTPS for GitHub Actions, GitHub, npm, Rust, Gradle, Maven, Google and the upstream runtime download. Never mount a Docker socket, home directory, release key or credential store. Keep signing credentials in a protected release environment with a separate clean execution context. CI caches are writable by build code and must never feed a signing job.

## Provision the runner

On avb-1, install Docker and prepare a readable Android SDK with accepted licenses, platform 36, platform-tools, build-tools 35.0.0 and 36.0.0, and NDK 28.2.13676358. The SDK is mounted read-only. From a reviewed revision build the two images in sequence when the host is idle.

```sh
export ANDROID_HOME=$HOME/sdks/android-sdk
docker build --pull -t irris-android-runner ci/android-runner
docker build --pull -t irris-android-network -f ci/android-runner/network.Dockerfile ci/android-runner
docker network create irris-android
install -d -m 700 "$HOME/.local/share/irris-ci"
install -m 755 ci/android-runner/{run,check-job}.sh "$HOME/.local/share/irris-ci/"
```

The image supplies Node 24, npm, JDK 17 and Rust 1.100 with the Android ARM64 target. It runs as the unprivileged user `runner`. Update the pinned Actions runner version and rebuild regularly, within [GitHub's runner update deadline](https://docs.github.com/en/actions/reference/runners/self-hosted-runners#runner-software-updates-on-self-hosted-runners). Automatic in-job updates are disabled.

The network helper creates a new network namespace per job. It uses NET_ADMIN inside that namespace to allow loopback and outbound public HTTPS, reject IPv4 private, link-local and reserved destinations, and disable IPv6. The job starts after the rules load and has no Linux capabilities. The helper is stopped after the job. Keep the host firewall in place for any sensitive services reachable via public addresses.

On a trusted machine, configure GitHub CLI with repository runner administration access and set up SSH to `avb-1` with a verified host key. Keep these credentials outside the build environment. The following command checks the public fork policy and sends only a short-lived registration token over SSH. Run the reviewed script once for each job.

```sh
ci/android-runner/register.sh
```

Check **Settings → Actions → Runners** for an idle `avb-1-…` runner with labels `self-hosted`, `linux`, `avb-1` and `irris-android`. Leave the SSH session open during the job. Each job unregisters its runner and Docker removes the containers. When no runner is online, GitHub queues eligible jobs.

## Optional continuous registration

The [user service template](irris-android-runner.service) is inactive by default. It requires ongoing access to GitHub CLI credentials and SSH on the trusted machine. Only deploy it with the machine owner's approval. Keep the reviewed script in `~/.local/share/irris-ci/register.sh` outside all working trees, with mode 0700, and the unit in the user's systemd configuration. Never load the script from a checked-out branch. Ensure the user manager can access the SSH agent, known host keys and GitHub CLI login.

While the user manager runs, the service waits for one job to finish, then starts another registration after 45 seconds. Inspect it with `systemctl --user status irris-android-runner.service`. When pausing for maintenance, wait for the current job to finish, stop the service and check for a remaining idle runner on GitHub and containers on avb-1. Do not start a second supervisor.

## Capacity

Use one Docker daemon. Reserve the container name `irris-android-ci` for **all** Irris builds on avb-1, including releases. The same runner may build unsigned release packages via a manual dispatch of `release.yml` on `main`. Sign them elsewhere. Docker rejects a second live container with the same name. Never parallelize cold builds on this host.

The container gets two CPUs, 5 GiB RAM and up to 1 GiB additional swap. The read-only job hook checks for at least 5 GiB available memory and 12 GiB free disk before checkout for both workflows. These are starting thresholds. Measure peak usage during the first clean build with `docker stats irris-android-ci`, `df -h` and `docker system df -v`. Pause other workloads if necessary. Cargo and Gradle each use one worker, Gradle parallel builds and persistent daemons are disabled, and Rust dev builds omit debug information and incremental files.

Only the dedicated `irris-ci-*` npm, Cargo registry/git and Gradle volumes survive between jobs. The workspace, Rust target directory and debug key are disposable. Check disk use before image upgrades and clean only those dedicated caches while the runner is stopped. Recreate them after any suspected compromise.

Both workflows reject an existing Irris library before invoking Tauri. With `IRRIS_CI_PREBUILT_ARM64=true`, the Gradle Rust task verifies that Tauri already linked this job's ARM64 library for the requested profile. This keeps the Rust compiler and Gradle JVM in separate phases. Leave the flag unset for normal IDE and local builds.

## Verify the installation

1. Dispatch **Android CI** on a trusted branch. Confirm the pinned RapidRAW revision in the npm install log, all checks green and a downloadable `irris-arm64-debug-<sha>` artifact. The workflow checks both native libraries in the APK.
2. On a disposable trusted branch add `export const ciProbe: number = "broken";` to `src/ci-probe.ts` and push. Expect TS2322 in the typecheck, skipped build and no artifact.
3. Remove the probe, push and open a PR. Confirm the new push and PR checks succeed. Record the green and red run URLs and artifact name in the issue. Verify external contributors require approval and fork PRs cannot reach the runner.

### Validation on 28 December 2026 (UTC)

- [Deliberate failure on avb-1](https://github.com/niklasonfire/Irris/actions/runs/52396109344) caught TS2322 in `src/ci-probe.ts`. GitHub skipped the build and upload and recorded no artifacts. [Removing the probe](https://github.com/niklasonfire/Irris/actions/runs/52397241524) restored a green build.
- [Push to main](https://github.com/niklasonfire/Irris/actions/runs/52406082886) checked out and prepared RapidRAW at `19c99d4c3200311f829bd44574f2631c22cfdc7c` on `avb-1-301d16751e54`. Checks, ARM64 build and native library verification passed. The [debug artifact](https://github.com/niklasonfire/Irris/actions/runs/52406082886/artifacts/18098555183) was `irris-arm64-debug-a49d5ba927792d71747f928cfaf21f4b369355e0` (391,098,613 bytes, seven-day retention).

These runs cover pushes. Confirm the pull request trigger separately on the next trusted same-repository PR using step 3 above.
