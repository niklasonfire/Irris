---
name: android-development
description: Use for Irris Android work involving Kotlin, Android lifecycle, permissions, storage, Tauri plugins, Gradle, APK builds or device testing. Also covers native Android architecture, Jetpack Compose, Hilt, Room and feature modules when requested.
---

# Android development for Irris

Start from the repository root. Read the Android section of README.md and inspect the nearest existing implementation before choosing a pattern.

## Locate the change

- For editor screens and interactions, start in the React and TypeScript code under `src/`. Keep shared UI there.
- For platform behavior, inspect `src-tauri/gen/android/app/src/main/`. Follow MainActivity.kt and the existing DocumentsPlugin.kt or UpdatesPlugin.kt for native integrations. Check manifest declarations and lifecycle handling.
- For changes crossing the Tauri bridge, trace the caller, Rust code in `src-tauri/src/` and Kotlin implementation. Keep command names, payloads, errors and cancellation behavior consistent.
- For builds, inspect package.json, `src-tauri/gen/android/settings.gradle`, the app Gradle file and ci/android-runner/README.md. Preserve the existing application ID and use the project's pinned versions and Gradle wrapper. Keep signing keys and credentials outside Git.

## Check the result

Run the relevant checks from package.json. For UI changes include `npm run typecheck` and relevant tests. For native changes use the Android CI build instructions or `npm run android:dev` on a connected ARM64 device. Exercise affected flows including permission denial or cancellation where applicable. Report which checks ran and any device coverage still missing.

## Optional native Android patterns

Use [native examples](NATIVE.md) for explicitly requested native features. Treat example dependency versions as illustrative. The templates and `scripts/generate_feature.py` assume a separate multi-module Gradle project with convention plugins. The generator overwrites files. Only run it in an empty scratch project and review the generated changes before integrating them.

## Quick Reference

| Task | Reference File |
|------|----------------|
| Project structure & modules | [modularization.md](references/modularization.md) |
| Architecture layers (UI, Domain, Data) | [architecture.md](references/architecture.md) |
| Jetpack Compose patterns | [compose-patterns.md](references/compose-patterns.md) |
| Gradle & build configuration | [gradle-setup.md](references/gradle-setup.md) |
| Testing approach | [testing.md](references/testing.md) |
