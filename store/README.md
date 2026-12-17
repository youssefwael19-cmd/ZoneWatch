# Zone Watch — Google Play package

Everything here is ready for the Google Play Console. The Android App Bundle (AAB) is already built and signed with the release key stored in the private folder (see below).

## What is in this folder

| Path | What it is |
| --- | --- |
| `listing.md` | Store listing text: app name, short description (75 of 80 chars), full description (1992 of 4000 chars), listing notes. |
| `graphics/feature-graphic-1024x500.png` | Feature graphic, 1024 x 500. |
| `graphics/icon-512.png` | High-res app icon, 512 x 512, the dark teal icon. |
| `graphics/feature-graphic.html` | Source of the feature graphic, for future edits. |
| `screenshots/01-splash.png` … `07-learning.png` | 7 phone screenshots, 1080 x 1920: splash, welcome card, home watch tab, market cards with prices and nearest zone, zone proximity list, journal, equity curve. Taken from the live site. |
| `android/twa-manifest.json` | Bubblewrap (Trusted Web Activity) config: package `com.zonewatch.app`, host `zonewatch.productecho.com`, dark teal colours `#071110`, existing icons, version 1.0.0 (code 2). |
| `build/zonewatch-1.0.0.aab` | Signed release App Bundle, ready to upload to Play. |
| `build/zonewatch-1.0.0.apk` | Signed release APK, for a quick test on a phone (optional). |
| `assetlinks.template.json` | Copy of the Digital Asset Links shape, for reference. |
| `tools/capture-screenshots.js` | Script that took the phone screenshots from the live site. |

The site serves `https://zonewatch.productecho.com/.well-known/assetlinks.json` from `public/.well-known/assetlinks.json` (see `server/index.js`). The file contains the SHA-256 fingerprint of the release key below. The route returns 404 while no real fingerprint is configured.

## Release key (keep private)

The release keystore and its passwords are saved **outside git** in the chat project folder:

```
private/android/zonewatch-release.keystore   (the key)
private/android/keystore-password.txt        (the keystore password and key password, plus alias)
```

Alias: `zonewatch`. Certificate: `CN=Zone Watch, OU=Mobile, O=Zone Watch`.
SHA-256 fingerprint:

```
BA:D0:E0:14:04:A9:C7:18:CE:19:24:0A:77:13:84:5E:E8:52:3A:EB:0A:FB:32:FD:13:0E:5A:AB:13:07:D5:A0
```

**Keep the keystore file and its passwords safe.** Play needs the same key for every future update. Download both files and store them in two safe places. `private/` is in `.gitignore`, so they are not in the public repo. Do not commit them.

## What Youssef must do first

1. Make a Google Play Console developer account (one-time fee, identity verification needed). Wait for the account to be approved.
2. In Play Console, create the app: name "Zone Watch", default language English, app (not game), free.
3. Upload `store/build/zonewatch-1.0.0.aab` in the release section. When Play asks about app signing, choose Play App Signing (recommended).
4. Copy the store listing from `store/listing.md` into the store listing page.
5. Upload `store/graphics/feature-graphic-1024x500.png`, `store/graphics/icon-512.png` and the 7 files in `store/screenshots/`.
6. Set the privacy policy URL to `https://zonewatch.productecho.com/privacy`.
7. Fill the Data safety form (no personal data collected, no ads), the content rating questionnaire (paper money only, no real-money trading) and the ads declaration (no ads).
8. Start a closed test with testers. New personal developer accounts must run a closed test with enough testers for 14 days before they can publish to production. The exact tester count is shown in Play Console.

### After the first upload: add the Play App Signing fingerprint

Google Play re-signs the app with its own key. For the app to open without the browser bar, the asset links file must include that key too.

1. In Play Console, open the app, then Test and release → Setup → App signing.
2. Copy the **SHA-256 certificate fingerprint** of the app signing key.
3. Do **one** of these:
   - Add it to the ProductEcho deploy environment as `ANDROID_SHA256_CERT_FINGERPRINT_PLAY`, or
   - Add it to `public/.well-known/assetlinks.json` as a second string in `sha256_cert_fingerprints` and push to `main`.
4. Check `https://zonewatch.productecho.com/.well-known/assetlinks.json` shows both fingerprints.

The existing fingerprint (upload key) can stay. Keep `ANDROID_SHA256_CERT_FINGERPRINT` for the upload key and `ANDROID_SHA256_CERT_FINGERPRINT_PLAY` for the Play key; the route merges both and removes duplicates.

## How the AAB was built

Built in the cloud chat environment with:

- JDK 17 (Temurin) and Android SDK command-line tools, build-tools and platform 36.
- Bubblewrap CLI 1.28.1, project generated from `android/twa-manifest.json`.
- Signed with `private/android/zonewatch-release.keystore` (alias `zonewatch`).
- Checks: `apksigner` reports package `com.zonewatch.app`, versionCode `2`, versionName `1.0.0`, label `Zone Watch`, cert SHA-256 `bad0e01404a9c718ce19240a7713845ee8523aeb0afb32fd130e5aab1307d5a0`. `jarsigner -verify` says `jar verified` on the AAB.

The generated Android project is not committed because Bubblewrap builds it from the manifest.

### Rebuild or make a new version later

You need a computer or cloud shell with JDK 17, Android SDK and Bubblewrap (`npm install -g @bubblewrap/cli`). Then:

1. Edit `store/android/twa-manifest.json`: increase `appVersionCode` by 1 (Play needs a higher code for every upload), set `appVersionName` to the new version, and point `signingKey.path` to the keystore file.
2. Generate and build:

   ```bash
   bubblewrap init --manifest https://zonewatch.productecho.com/manifest.webmanifest
   # copy your settings into twa-manifest.json, then:
   export BUBBLEWRAP_KEYSTORE_PASSWORD='...'
   export BUBBLEWRAP_KEY_PASSWORD='...'
   bubblewrap build --directory . --manifest twa-manifest.json
   ```

3. Upload the new `app-release-bundle.aab`.

## Play Store checklist

- [ ] Developer account approved
- [ ] App created in Play Console
- [ ] AAB uploaded and Play App Signing enabled
- [ ] Store listing text pasted
- [ ] Icon, feature graphic and 7 screenshots uploaded
- [ ] Privacy policy URL set to `https://zonewatch.productecho.com/privacy`
- [ ] Data safety, ads and content rating forms filled
- [ ] Play App Signing SHA-256 added to asset links (after first upload)
- [ ] Closed testing done, then production release
