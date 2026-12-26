# AlignTraits mobile app: updates from your website, 26 December 2026

Android and iPhone, built in Flutter from the approved designs. Version 1.0.0, build 9 or higher.

**This version has not been compiled yet.** The first run on GitHub may show errors. Send them back and they will be fixed.

Push the backend and website updates first (aligntraits-backend-app-download.zip, aligntraits-frontend-app-download.zip).

## New in this version

- When the app opens it asks AlignTraits if there is a newer version. If so, a sheet shows "A new version is ready" with your words about what is new. "Later" is quiet for three days.
- When you switched on "Students must update", the old version stops on "Time for a quick update".
- Never during a practice exam, the survey or a payment, and never together with the question about notifications.
- Every GitHub run now makes two files, and gives each run a higher number by itself:
  - **aligntraits-android**: `app-release.apk` for your website. Always Paystack.
  - **aligntraits-play-store**: `app-release.aab` for Google Play. Only made once the permanent key is in place. It never sends students to the website for an update, because Google does not allow that.

## The Firebase file

`google-services.json` stays next to `pubspec.yaml`. It holds the app's public ids. **Never put the other file here**, the one from "Generate new private key": it goes only on Railway, as `FIREBASE_KEY`.

## Paying for a plan

The website file always uses Paystack. For the Google Play file, change one line at the top of `.github/workflows/app.yml`:

    PLAY_STORE_PAYMENT: paystack      ->      PLAY_STORE_PAYMENT: google

Google's rules ask for its own payment in Play Store apps, so with `paystack` Google may refuse the app. Change it to `google` only when its key is on Railway (`GOOGLE_PLAY_KEY`) and `full_year` and `three_months` are for sale in Play Console. Before that, the app would show no prices.

## The permanent key

Needed once, before the app goes on your website or to Google Play, so that a new version installs on top of the old one. Your admin page refuses a file without it.

1. Make this repository private.
2. On its page: **Code**, **Codespaces**, **Create codespace on main**. In the terminal at the bottom type `bash tool/make_key.sh`.
3. Save the file `aligntraits.jks` and the password somewhere safe, away from GitHub. If they are lost, the app can never be updated outside Google Play.
4. **Settings**, **Secrets and variables**, **Actions**: add `APP_KEY` (the text in APP_KEY.txt) and `APP_KEY_PASSWORD`.
5. Delete the codespace. Never send the key or the password to anyone, also not to Claude.

## It uses your live website data

By default the app talks to `https://api.aligntraits.com`. An account you create is a real account. Use a test email.
To use a test backend: `flutter run --dart-define=API_URL=https://your-test-backend/api/v1`

There are no keys or passwords in this folder, and none should be added.

## Way 1: build it on GitHub, nothing to install

1. Open your repository, **Add file**, **Upload files**, and drag in everything inside this folder.
2. Click **Commit changes**.
3. Open **Actions**, then the newest run called **App**. It takes about 10 minutes.
4. Green: download **aligntraits-android** at the bottom, unzip it and open the `.apk` on an Android phone.
5. Red: open the failed step, copy the message and send it to Claude.

This makes the Android app only. iPhone needs way 2 on a Mac.

## Way 2: on your computer

1. Install Flutter 3.44 or newer: https://docs.flutter.dev/get-started/install
2. In this folder: `dart run tool/setup.dart`
3. Then: `flutter analyze`, `flutter test`, `flutter run`

iPhone also needs a Mac with Xcode.

## By hand, only if setup stops

1. `flutter create --org com.aligntraits --project-name aligntraits --platforms android,ios .` then delete `test/widget_test.dart`
2. `android/app/src/main/AndroidManifest.xml`: label `AlignTraits`, `android:allowBackup="false"`, and the `android.permission.INTERNET` permission
3. `android/app/build.gradle` or `build.gradle.kts`: lowest Android version 24, and `applicationId` `com.aligntraits.app` (the same ID on iPhone, in Xcode)
4. In the manifest, the `CallbackActivity` block from `tool/setup.dart` (Google sign in), and in `MainActivity.kt` the `aligntraits/phone` channel from the same file
5. `ios/Runner/Info.plist`: display name `AlignTraits`, and `NSPhotoLibraryUsageDescription` with a sentence about the profile photo
6. `flutter pub get`, then `dart run flutter_launcher_icons`

## Check on a phone

1. Install the file from the first green run with the permanent key. Remove the old test app first, only this once.
2. Put the same file up in Admin, Website, Android app.
3. Run the build again on GitHub (Actions, App, Run workflow) and put the new file up too.
4. Open the app: "A new version is ready" shows. Download it and install it on top. You are still signed in.
