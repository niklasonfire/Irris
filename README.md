# Irris

<img src="./src/assets/irris.svg" width="104" height="104" alt="Irris">

An independent Android photo editor for Immich and local files. Open a photo in the viewer, choose **Edit** and adjust it with RapidRAW’s processing engine. The app reads and writes RapidRAW sidecars, supports offline edits and can stack rendered versions in Immich.

This is a preview for Android ARM64. It shares the Android application ID `io.github.CyberTimon.RapidRAW` with the earlier mobile previews. To update an existing installation in place, sign with the same key. The signing key and Immich credentials stay outside Git.

## Getting started

Use a Linux checkout with Git, tar, symbolic links, Node.js 24 LTS and npm. The first install needs access to GitHub and the npm registry.

```sh
git clone --recurse-submodules https://github.com/niklasonfire/Irris.git
cd Irris
npm ci
npm run typecheck
npm run lint
npm run i18n:check
npm test
npm run build
```

The install runs `npm run prepare` and initializes the submodule if needed. Run it again after changing the core revision, a patch or a mobile translation. Vite builds the web assets. Opening photos and rendering require the native Android host.

## Android

The [Android CI setup](ci/android-runner/README.md) describes the isolated ARM64 build on avb-1, its resource limits and the trust policy for pull requests.

[Android CI](ci/android-runner/README.md) runs the project checks and builds an ARM64 debug APK on avb-1 for branch pushes and trusted pull requests. Download the artifact from the Actions run. It uses a disposable debug key.

For a smaller installable APK on a clean test device, run [Android release](docs/android-release.md#test-and-ship) on `main` with **Preview** selected and **Publish** unchecked. Download the `irris-rehearsal-preview-…` artifact within one day. Each run uses a different signing key. Use published Previews for in-place updates.

The full-color icon lives in `src/assets/irris.svg`. After changing it, run `npm run icons` to refresh the Tauri and Android icons. The themed icon has a separate monochrome vector in `res/drawable/ic_irris_mono.xml`.

Install JDK 17 or newer, Android SDK 36 with build tools and platform tools, NDK 28.2.13676358 and Rust via rustup. Set `JAVA_HOME`, `ANDROID_HOME` and `NDK_HOME` to the corresponding directories. Gradle uses the included wrapper. The first native build downloads dependencies and the SHA-256-checked ONNX runtime through the upstream build script.

```sh
rustup toolchain install 1.100 --target aarch64-linux-android
export CARGO_BUILD_JOBS=1
npm run android:dev
```

Connect an ARM64 Android device with USB debugging enabled for development. For a signed release, create the ignored file `src-tauri/gen/android/keystore.properties` locally. Set `storeFile` to the absolute path of the keystore, `keyAlias` to its signing alias and `password` to the shared key and store password. Run `npm run android:build`. The output is under `src-tauri/gen/android/app/build/outputs/apk/universal/release/`.

### Immich OAuth on Android

In the identity provider's client for Immich, add the exact redirect URI
`io.github.cybertimon.rapidraw://oauth/callback` alongside any existing
redirects. Keep the existing Immich app and web URIs. The provider must
allow custom schemes and S256 PKCE. The built-in Immich mobile redirect
for its own app cannot return a login to Irris.

Enable OAuth in [Immich's administration settings](https://docs.immich.app/administration/oauth/).
After entering the server address in Irris, use **Continue** to see its
available login methods. The browser returns to the pending Irris sign-in.
Cancelling or closing Irris during sign-in leaves the previous account
active. Reopen Irris and start a fresh sign-in after a process restart.

## How the core is integrated

[RapidRAW by Timon Käch and contributors](https://github.com/CyberTimon/RapidRAW) currently ships its renderer and sidecar code inside its Tauri application. The selected revision has no standalone core crate. This project supplies a build adapter.

- The Git submodule at `vendor/rapidraw` pins the unmodified upstream source. The mobile app has its own Git history.
- `scripts/prepare-core.mjs` extracts the needed sources into the ignored `.rapidraw/` directory, applies `core/patches/`, links the Rust modules from `core/extensions/` and merges mobile strings. Direct edits in the generated directory are discarded on regeneration.
- The app in `src-tauri/` owns the Android entry point, Tauri context, configuration and packaging. Cargo links the generated `rapidraw-core` library as a path dependency. It still uses upstream Tauri commands, private modules and shared resources.
- `src/main.tsx` starts the mobile UI directly. The code in `src/mobile/` uses shared editor utilities and components through the `@rapidraw/` alias.

For a core upgrade, check out the desired upstream commit in the submodule and stage the new pointer with `git add vendor/rapidraw`. Run `npm run prepare`, review the patches against that revision and rerun the checks above. Test local JPEG and RAW previews on Android, sidecar round trips with desktop, offline reconciliation and the cover of a saved Immich stack before adopting the new revision.

## License

GNU Affero General Public License v3.0. See [LICENSE](LICENSE). The RapidRAW engine, shared components, Android scaffolding and associated assets originate from RapidRAW. The mobile interface, Immich integration and Android adaptations are maintained in this repository. Bundled third-party components retain their respective licenses.
