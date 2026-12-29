# Android gallery verification

Tested on 2026-12-29 with an ARM64 debug APK, Android 16 (API 36) on an x86-64 emulator with ARM translation, WebView 133, a 720 × 1560 display and a dedicated Immich 4.0.1 library. The fixture contains 500 synthetic JPEGs across 14 months. No account credentials or server address are needed in the repository.

## Reproducing the checks

1. Run `npm run prepare`, `npm run typecheck`, `npm run lint`, `npm run i18n:check` and `npm test`. Run `cargo +1.100 test --locked --manifest-path tests/timeline/Cargo.toml` for the SQLite restart and removal tests.
2. With Vite running and Playwright and Chromium available, run `node --test --test-concurrency=1 tests/browser/*.cjs`. These tests use simulated Android IPC. They include a 20,000-photo grid, interrupted synchronization, a 1,200-photo cache fill with a small quota, and late local matches.
3. Build with `npm run android:build -- --debug`. Use a disposable device and a dedicated account. Connect once over unmetered Wi-Fi and leave Photos at the top. Check that the local index reaches the full library without scrolling.
4. Switch Wi-Fi off during a cold thumbnail fill. Check the file count in the app's cache, then restore Wi-Fi. Once cached, disable Wi-Fi and mobile data, force-stop Irris, reopen it and scroll from newest to oldest. Check actual pixels in the gallery, including a locally matched tile.
5. Give Irris limited access to a device album with a byte-identical cloud copy and a device-only image. Change the selection after Android recreates the activity. Check that removing access falls back to the cached cloud thumbnail and restoring access uses the device photo again. Select the camera output album, capture a photo, then move it outside the selected albums. Return to Photos after each change.
6. Open a cloud photo with two cloud neighbors and swipe through a neighboring cloud image into a local match. Check preview reuse and local display. Avoid editing or uploading the fixture.

## Observations

- SQLite held 500 distinct timeline entries, each with a checksum and ThumbHash. The Wi-Fi interruption held the cache at 121 files across two samples four seconds apart. After reconnecting it reached 500 without another user action.
- After an offline cold start, 500 of 500 cloud identities displayed sharp images during traversal. One used its matching device image. At most 33 cloud tiles were mounted at once on this display. The camera capture appeared on return and disappeared after moving it away.
- The 500 thumbnail files contained 5,960,838 bytes and occupied 8,840 KiB on disk. At the observed mean size, 400 encoded thumbnails use about 4.55 MiB. The in-memory limit is 400 entries or 16 MiB of encoded data, whichever comes first. The byte limit bounds larger files. Five viewer previews have a separate cache. Decoded bitmaps, WebView and native allocations are additional.
- Android reported 449,918 KiB total process PSS after the mixed offline traversal. This includes the debug runtime and ARM translation. It is not a measurement of the thumbnail cache alone. Physical-device memory pressure and frame timing remain unmeasured.
- The full run passed 34 Node tests, 36 Chromium tests and 3 SQLite tests. Disk exhaustion and very large libraries were simulated. The Android emulator exercised the real Immich API, Wi-Fi changes, offline startup, album permissions and camera.
