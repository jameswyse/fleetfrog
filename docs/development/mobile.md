# Run the mobile apps

From the repository root, run `pnpm install --frozen-lockfile` and `pnpm demo --mobile`. The demo uses port 57420 on loopback and a temporary PostgreSQL database. It signs you in as Kit. Don't expose it on the network. Restart the demo for a new request to approve or decline.

Both builds bundle the dashboard's Lucide icons and tool names. Xcode uses the Node version installed by `pnpm install`. Make sure Android Studio can find `pnpm` on its path. The hub supplies uploaded pictures and 64×64 PNGs for devices and logos. Run `pnpm --dir apps/web exec node iconPictures.ts` after changing the catalogue or artwork. Commit the updated lookup and picture pack so phones and T3 Code get identical bytes from every build. For machine icons, both native apps also bundle 360×288 PNGs from `apps/mobile/art/drawable-nodpi`. Use the device name with hyphens changed to underscores after `device_`, then map the name to that resource in Android's `MachineIcon.kt`.

## iPhone and iPad

Open [the iOS project](../../apps/mobile/ios/FleetFrog.xcodeproj) in Xcode. Choose an iPhone or iPad simulator and run the FleetFrog scheme. To build without signing, run

```sh
pnpm exec xcodebuild -project apps/mobile/ios/FleetFrog.xcodeproj -scheme FleetFrog -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

Run `pnpm exec swift test --package-path apps/mobile/ios` on a Mac to test interrupted reads, project pictures, hub selection across windows and layouts, and the isolation of saved websites without opening the simulator.

For the UI tests, run KeyboardTests in Xcode with the local demo open. On iPhone, start on Projects to check that leaving and reopening a project loads its problems. On a full-screen iPad, start on Fleet to check the machine details, arrow keys and Command-F.

The iOS app and its widget use the same App Group for plan limits. Local simulator builds need no development team. A device build would need an App Group provisioned for both targets.

## Prepare a TestFlight build

Run `pnpm exec bash apps/mobile/ios/testflight.sh archive` on a Mac with Xcode. It builds the app and widget for iPhone and iPad without signing in or signing either target. The last line gives the path to the unsigned archive. The app and widget use the current Unix time in seconds as their build number. Run one build at a time on the same Mac.

Before uploading, set up the app in App Store Connect and give `dev.fleetfrog.app` and `dev.fleetfrog.app.WeeklyLimits` access to `group.dev.fleetfrog.app`. Turn on Push Notifications for `dev.fleetfrog.app`. Use a team key that allows automatic signing and uploads. If Xcode needs a [development provisioning profile](https://developer.apple.com/help/account/devices/register-a-single-device/), the team needs a registered device. [Cloud signing](https://developer.apple.com/help/account/certificates/cloud-managed-certificates/) requires permission to use the team's distribution certificate.

Set `APPLE_TEAM_ID`, `APP_STORE_CONNECT_KEY_ID` and `APP_STORE_CONNECT_ISSUER_ID` in your shell. Set `APP_STORE_CONNECT_KEY_PATH` to the absolute path of the team's private `.p8` file outside the repository.

Run `pnpm exec bash apps/mobile/ios/testflight.sh export` to sign the app and widget and save a local IPA in `apps/mobile/ios/DerivedData/TestFlight/<build>/export`. Both export and upload allow Xcode to create or update signing certificates and provisioning profiles.

Run `pnpm exec bash apps/mobile/ios/testflight.sh upload` to build again, sign and upload to App Store Connect. Check the build under TestFlight after Apple processes it.

## Android

Open [the Android project](../../apps/mobile/android) in Android Studio. Use Gradle 9.3.1, JDK 17 or 21 and Android SDK 36. To build with Gradle on your path, run

```sh
pnpm exec gradle -p apps/mobile/android testDebugUnitTest assembleDebug
```

Use an emulator with a browser that supports Custom Tabs.

With an emulator running, check that a saved website can't reach the network with

```sh
pnpm exec gradle -p apps/mobile/android connectedDebugAndroidTest
```

It opens a made-up hostile site in the website viewer and uninstalls the debug app afterwards.

## Conversation pages

The mobile reader starts at `/mobile/v1/sessions/{session}/0` and follows `next` for later messages. When a page offers `canJump`, the app can go straight to `/mobile/v1/sessions/{session}/ending/latest`. Pass the returned `previous` value in place of `latest` to read the preceding page. Both directions return messages in chronological order. The cursor includes the first event to fetch. Setup and tool results don't count towards the page limit.

## Try the demo

Choose **Connect to local demo** in a debug build. The iOS simulator reaches the hub at 127.0.0.1 and the Android emulator at 10.0.2.2. Approve or decline the waiting request in the browser sheet. Close it and check the request has gone. Restarting the demo ends all sign-ins. Pull down on a list or detail page to refresh it. Return to the app after switching away to get the latest data. Open Usage and add Weekly limits to the simulator's Home Screen. Tap the widget to open Usage again.

The demo doesn't send notifications, so the app hides its notification switches there. A simulator on a Mac with Apple silicon gets a device token from Apple's sandbox, but only a hub with a push key can send to it.

## Mobile Library

A hub advertises `library` in `GET /mobile/v1` when it serves the routes for reading the Library. Recent returns the web Library's activity groups, including saves, opens and files shown in chat. Folders, Search and project recent pages return an opaque cursor. If a request with an `after` cursor returns `400`, including after a hub restart, reload the first page. For a saved website, fetch its manifest and listed files in the signed-in native client. Display the files in a separate sandbox that only serves that manifest's local paths, with scripts, network access and app storage disabled. Keep the bearer token and cookies out of the viewer.

Remove an offline item copy only when item details returns HTTP 404 with `{"reason":"LibraryItemUnavailable"}`. Keep the copy on other item detail errors. If a download or preview returns 404, check item details again.

## Organise the Library from a phone

A hub that advertises `libraryEdits` also serves an item's comments and versions, and accepts edits from phones connected since then. `canOrganizeLibrary` in `GET /mobile/v1/sign-in` says whether this sign-in can edit. If it's false, offer to connect again and keep the offline files, because the sign-in still works for reading.

Give each change, undo and comment a new lowercase UUID, and send the same UUID again when a reply is lost. The hub applies it once. Send `was` with the value the app was showing, so the hub can refuse an edit to something that has since changed. If a move would let more agents open an item, the hub replies `ConfirmSharing` and changes nothing until the app sends their IDs in `accepted`.

The routes and their fields are in [`mobileLibraryV1.ts`](../../packages/protocol/src/dashboard/mobileLibraryV1.ts).
