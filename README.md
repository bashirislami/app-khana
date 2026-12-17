# Open App — Android project

Native Android WebView shell for Open App. The app UI is bundled at `app/src/main/assets/index.html`.

## Build
GitHub Actions builds a debug APK on every push to `main` and on manual dispatch. Download the `OpenApp-debug-apk` artifact from the workflow run.

## Current implementation notes
- Android DownloadManager handles APK transfers and reports real byte progress.
- Android's package installer handles installation and asks the user to confirm.
- External top-level navigation is blocked in the WebView.
- This is a debug build workflow, not a Play Store release/signing pipeline.
- The existing UI asset and native bridge still require full device QA before release.
