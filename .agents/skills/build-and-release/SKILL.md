---
name: build-and-release
description: >-
  Build a signed arm64 Android release APK for Pod Wizard, verify its signature
  and manifest metadata, and publish a GitHub Release with release notes and the
  APK attached for Obtainium. Use when the user asks to build an APK, bump the
  app version, or publish a new Pod Wizard release.
---

# Build and Release Pod Wizard (Android APK)

Follow `BUILDING.md` and the steps below whenever building or releasing a new Pod Wizard APK. Only build when explicitly asked.

## 1. Pre-flight checks
1. Run quality gates and confirm everything passes:
   ```bash
   npx tsc --noEmit
   npx expo lint
   npm test
   ```
2. Bump `expo.version` (`X.Y.Z`) and increment `expo.android.versionCode` in `app.json`.
3. Commit all changes **before** running `expo prebuild` (so prebuild's edits to `package.json` can be reverted cleanly).

## 2. Generate `android/` and build release APK
1. Ensure `JAVA_HOME` (JDK 17+) and `ANDROID_HOME` (Android SDK with platform 36, build-tools 36.0.0, NDK 27.1.12297006) are set.
2. Run prebuild:
   ```bash
   npx expo prebuild --platform android --clean --no-install
   ```
3. Revert **only** the `android` and `ios` npm script lines that prebuild rewrote in `package.json` (keep `expo start --android` / `expo start --ios`). Never run a blanket `git checkout package.json` if dependencies changed.
4. Build the signed arm64 release APK from `android/` with `--no-daemon` (run asynchronously; builds take ~6–10 minutes):
   ```bash
   ./gradlew.bat assembleRelease -PreactNativeArchitectures=arm64-v8a --no-daemon
   ```
   Output: `android/app/build/outputs/apk/release/app-release.apk`. Copy a release-named copy to `android/app/build/outputs/apk/release/PodWizard-X.Y.Z.apk`.

## 3. Verify the APK
1. Verify signature and confirm the SHA-256 certificate digest matches Pod Wizard's release key (`6d594eca4553fce6729bb5b532489a3fa335375b2c708cf6a8a15a150a59b736`):
   ```bash
   apksigner verify --print-certs android/app/build/outputs/apk/release/PodWizard-X.Y.Z.apk
   ```
2. Verify package name (`org.caster.app`), `versionCode`, `versionName`, and permissions (confirm no Google Play services or blocked permissions slipped in):
   ```bash
   aapt2 dump badging android/app/build/outputs/apk/release/PodWizard-X.Y.Z.apk
   ```

## 4. Publish to GitHub (when requested)
1. Audit outgoing commits (`git log origin/main..HEAD -p`) to confirm no secrets, keys, or personal data are present.
2. Tag the release commit `vX.Y.Z` and push `main` and the tag:
   ```bash
   git tag vX.Y.Z
   git push origin main vX.Y.Z
   ```
3. Create a GitHub Release on `jjroth001/PodWizard` for tag `vX.Y.Z` titled `Pod Wizard X.Y.Z` with `PodWizard-X.Y.Z.apk` attached as a release asset (Obtainium updates directly from GitHub Releases). Follow the established release notes format:
   - Opening line: `Installs over <prev> and keeps your podcasts.`
   - Plain-words `## New` / `## Fixed` / `## Faster` sections (as applicable) with **bold lead-ins**.
   - Closing line: `Built for arm64 phones. Signed with Pod Wizard's own release key; no Google Play services.`
4. Verify the published release and uploaded asset via `https://api.github.com/repos/jjroth001/PodWizard/releases/latest` before reporting completion.
