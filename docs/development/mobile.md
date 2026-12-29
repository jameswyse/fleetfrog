# Run the mobile apps

From the repository root, run `pnpm install --frozen-lockfile` and `pnpm demo --mobile`. The demo uses port 57420 on loopback and a temporary PostgreSQL database. It signs you in as Kit. Don't expose it on the network. Restart the demo for a new request to approve or decline.

## iPhone and iPad

Open [the iOS project](../../apps/mobile/ios/FleetFrog.xcodeproj) in Xcode. Choose an iPhone or iPad simulator and run the FleetFrog scheme. To build without signing, run

```sh
pnpm exec xcodebuild -project apps/mobile/ios/FleetFrog.xcodeproj -scheme FleetFrog -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

## Android

Open [the Android project](../../apps/mobile/android) in Android Studio. Use Gradle 9.3.1, JDK 17 or 21 and Android SDK 36. To build with Gradle on your path, run

```sh
pnpm exec gradle -p apps/mobile/android assembleDebug
```

Use an emulator with a browser that supports Custom Tabs.

## Try the demo

Choose **Connect to local demo** in a debug build. The iOS simulator reaches the hub at 127.0.0.1 and the Android emulator at 10.0.2.2. Approve or decline the waiting request in the browser sheet. Close it and check the request has gone. Restarting the demo ends all sign-ins.
