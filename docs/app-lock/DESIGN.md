# App lock: design for the implementer

Status: Phase 1 design. Nothing here is implemented. The recommended option (full-screen lock after time away) is assumed; kupraki's choice on the decision card overrides it. FINDINGS.md holds the evidence; this file holds the build plan.

## 1. Goal and non-goals

Goal: on the Android app, balances are not visible to someone holding an unlocked phone, a recent-apps thumbnail, or a screenshot, unless they pass the phone's own screen lock (fingerprint, face, PIN, pattern or password). The web app gets the same lock as an opt-in on browsers that support a platform authenticator.

Non-goals:
- Encrypting Supabase data at rest on the device. The Supabase session stays as it is.
- Replacing the vault passphrase. The vault still guards bank logins on its own terms.
- Locking the sign-in page.

## 2. Behaviour

| Event | Behaviour |
|---|---|
| Cold start, lock on | Lock screen shows before any balance renders; the system prompt opens by itself. |
| App hidden, back within timeout | No lock. |
| App hidden, back after timeout | Lock screen shows on resume; prompt opens by itself. |
| Timeout set to "Immediately" | Any return from the background locks. |
| Prompt cancelled | Lock screen stays, with an Unlock button. |
| Prompt fails 5 times (system lockout) | System message shown; Unlock retries later. Sign out stays available on the lock screen. |
| Lock falls due during a refresh | Lock is deferred and shown as soon as the refresh controller reports idle. |
| Screen lock removed from the phone after turning the setting on | Lock screen asks for the Supabase account password (re-authenticate), then offers to turn the app lock off. It never opens without a check. |
| No screen lock on the phone | Settings toggle is disabled with the text "Set up a screen lock on this phone first." |

Timeout choices: Immediately, 1 minute, 5 minutes (default), 15 minutes.

## 3. Components

### 3.1 Native plugin `AppLockPlugin` (Android)

Location: `android/app/src/main/java/com/itsluminous/bankroll/applock/AppLockPlugin.java`, registered in `MainActivity.java` next to the three existing plugins (:29-31).

Methods (Capacitor `@PluginMethod`):

| Method | Returns | Notes |
|---|---|---|
| `isAvailable()` | `{ available: boolean, reason?: 'NO_SCREEN_LOCK' \| 'UNSUPPORTED' }` | `KeyguardManager.isDeviceSecure()` (API 23+). |
| `authenticate({ title, subtitle })` | resolves `{ ok: true }`; rejects `CANCELLED`, `LOCKOUT`, `NO_SCREEN_LOCK`, `ERROR` | See 3.2. |
| `setSecureWindow({ enabled })` | void | Adds or clears `WindowManager.LayoutParams.FLAG_SECURE` on the activity window, on the UI thread. |

The plugin keeps no secret and no state; the web layer owns all lock state. It must never resolve `ok` on an error path (fail closed). This is the main difference from PersonalFinance.

### 3.2 Prompt implementation: three routes, pick one on approval

1. **`androidx.biometric:biometric:1.4.0`** (Apache-2.0). `BiometricPrompt` with `BIOMETRIC_STRONG | DEVICE_CREDENTIAL` on API 30+, `BIOMETRIC_WEAK | DEVICE_CREDENTIAL` on 28-29, and the library's own credential fallback below. Requires `MainActivity` to be a `FragmentActivity`; Capacitor's `BridgeActivity` extends `AppCompatActivity`, which is one. Pulls `kotlin-stdlib 2.2.20`, `lifecycle-process 2.8.7` and others; run `./gradlew :app:dependencies --configuration releaseRuntimeClasspath` first and check for Kotlin version clashes with Capacitor 8.3.8.
2. **`androidx.biometric:biometric:1.1.0`** (Apache-2.0). Same API, no Kotlin. Older, and `BIOMETRIC_STRONG | DEVICE_CREDENTIAL` is not supported below API 30 in this version; use `setDeviceCredentialAllowed(true)` there.
3. **No library.** API 30+: framework `android.hardware.biometrics.BiometricPrompt` with `setAllowedAuthenticators(BIOMETRIC_STRONG | DEVICE_CREDENTIAL)`. API 24-29: `KeyguardManager.createConfirmDeviceCredentialIntent(title, subtitle)` launched with the activity-result API; this shows the phone's PIN/pattern screen, and on most phones offers fingerprint there too. More code, two paths to test, no new dependency.

The design worker's preference is route 1 if the Gradle report shows no clash, otherwise route 3. Route 2 is the fallback if kupraki wants a library but no Kotlin.

Add to `android/app/build.gradle` dependencies block (:90-101) only for routes 1 or 2.

### 3.3 Web plugin (browser)

`src/lib/app-lock/web-authenticator.ts`, used only when `isNativeApp()` is false and the desktop setting is on.

- `isAvailable()`: `window.isSecureContext && PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable()`.
- `authenticate()`: throwaway `navigator.credentials.create` with `authenticatorAttachment: 'platform'`, `userVerification: 'required'`, as PersonalFinance does, BUT every error rejects. Only a resolved credential counts as unlocked.
- `setSecureWindow`: no-op.

A browser lock is a privacy screen, not security: anyone with devtools can remove it. Say so in the setting's help text ("Hides balances on this browser until you confirm it is you").

### 3.4 `AppLockProvider` (React)

Location: `src/components/app-lock/app-lock-provider.tsx`, context in `app-lock-context.ts`.

Mount inside the signed-in tree, wrapping the dashboard, **outside** the refresh UI so the overlay can sit over it. In `app-providers.tsx` it goes inside the auth provider and around (not inside) `VaultProvider`.

State:
```
type AppLockState =
  | { status: 'disabled' }
  | { status: 'unlocked'; hiddenAt: number | null }
  | { status: 'locked'; reason: 'cold-start' | 'timeout' }
  | { status: 'pending-lock' }   // lock due, refresh running
```

Rules:
- Children are **always rendered**. When locked, render an opaque overlay (`fixed inset-0 z-[100] bg-background`) on top and set `aria-hidden` plus `inert` on the content wrapper. Never unmount children: the refresh controller (`use-refresh-controller.ts:101`) and any OTP or captcha wait live in that tree.
- Initial state when enabled: `locked/cold-start`, decided synchronously from the stored setting so no balance frame paints first. Read the setting from `localStorage` before first render (a tiny inline read in the provider's initialiser); this is a preference, not a secret.
- Background tracking: `@capacitor/app` `appStateChange` on native (already part of Capacitor core API surface; confirm it is installed, otherwise use `document.visibilitychange`, which works in the WebView). Record `hiddenAt = Date.now()` on hide. On show, if `now - hiddenAt >= timeoutMs`, go to `locked/timeout`. Use wall-clock time, not a running `setTimeout`, so a suspended WebView still locks correctly.
- Refresh interaction: subscribe to a boolean `isRefreshRunning` exposed by the refresh controller (add a small selector if none exists). If a lock is due while it is true, go to `pending-lock`; when it turns false, go to `locked/timeout` and open the prompt. Do not cancel, pause or touch the run.
- Bank windows: while `isRefreshRunning`, bank WebViews may be on screen above the app. They are covered only by FLAG_SECURE for thumbnails and screenshots. This is why the lock is deferred rather than drawn underneath them.
- On unlock success: `unlocked`, `hiddenAt = null`.
- Auto-prompt: on entering `locked`, call `authenticate()` once after the overlay paints (`requestAnimationFrame`). On cancel, wait for the Unlock button. Do not loop.
- Sign out button on the lock screen calls the existing Supabase sign-out; that clears the lock as the tree unmounts.

### 3.5 FLAG_SECURE

- On when the app lock setting is on, from app start (`setSecureWindow(true)` in the provider's first effect, and also read natively in `MainActivity.onCreate` from Capacitor Preferences or SharedPreferences so the very first frame and the first thumbnail are covered).
- Separate setting? Default: tie it to the app lock setting, with an extra row "Allow screenshots" (off). Overrule if kupraki takes screenshots of the dashboard often.
- Note: FLAG_SECURE also blanks the bank WebViews in screenshots and screen recordings, which affects bug reports.

### 3.6 Vault relationship

Unchanged in this phase. Later, `VaultProvider` can receive a `deviceUnlock` implementation (seam at `vault-context.ts:14-19`) backed by the same `AppLockPlugin.authenticate`. Passing the app lock must not unlock the vault, and vice versa.

## 4. Settings UI

Add an "App lock" card to `src/components/settings/settings-view.tsx`, above the Vault card, using the existing Card, Switch and Select components:

| Row | Control | Help text |
|---|---|---|
| Lock with the phone's screen lock | Switch | Fingerprint, face or PIN, as when you unlock the phone. |
| Lock after the app is away for | Select (Immediately / 1 / 5 / 15 min) | A refresh in progress is never interrupted. |
| Also lock in desktop browsers | Switch (web only, default off) | Uses Touch ID or Windows Hello where the computer has it. |
| Allow screenshots | Switch (native only, default off) | When off, the recent-apps preview and screenshots are blank. |

Turning the main switch on calls `authenticate()` first; it is only saved on success. Turning it off also requires `authenticate()`.

Storage key: `bankroll-app-lock` in `localStorage` (`{ enabled, timeoutMs, desktop, allowScreenshots }`), mirrored to native SharedPreferences for FLAG_SECURE at launch.

i18n keys (follow the app's existing string location): `appLock.title`, `appLock.enable`, `appLock.enableHelp`, `appLock.timeout`, `appLock.timeoutHelp`, `appLock.desktop`, `appLock.desktopHelp`, `appLock.allowScreenshots`, `appLock.allowScreenshotsHelp`, `appLock.locked`, `appLock.lockedHelp`, `appLock.unlock`, `appLock.signOut`, `appLock.noScreenLock`, `appLock.lockout`, `appLock.promptTitle`, `appLock.promptSubtitle`.

## 5. Lock screen UI

As in `app-lock-mockups.html`, Option 2: wallet icon, "Balance Tracker", "Locked. Unlock with your fingerprint, face or screen lock.", primary Unlock button, small Sign out link. Uses `bg-background`, `text-foreground`, `text-muted-foreground`, `Button` default variant. Works in light and dark themes via the existing tokens.

## 6. Tests

Jest + React Testing Library:
- Provider starts `locked` on cold start when enabled; no balance text in the accessible tree before unlock.
- Children stay mounted while locked (a child effect cleanup spy is not called).
- Hide then show within the timeout: stays unlocked. After the timeout (fake `Date.now`): locks.
- Lock due while `isRefreshRunning`: state `pending-lock`, overlay not shown; flips to `locked` when the refresh ends; refresh controller receives no cancel.
- Every `authenticate()` rejection keeps the lock (CANCELLED, LOCKOUT, NO_SCREEN_LOCK, ERROR). This is the regression test for the PersonalFinance fail-open.
- Settings: enabling requires a successful prompt; failure leaves it off.
- Web authenticator: `create()` rejection of any kind returns false.

Android (instrumented or manual checklist, Phase 2):
- FLAG_SECURE: recent-apps thumbnail blank; screenshot blocked.
- Cold start, resume after timeout, cancel, five failures, no screen lock, screen lock removed after enabling.
- Refresh with an OTP wait: switch to SMS app and back past the timeout; refresh keeps waiting, lock shows only after it ends.
- API 24, 29 and 34+ devices or emulators for route 3.

## 7. Rollout

1. kupraki picks the option and the dependency route.
2. Native plugin + FLAG_SECURE, behind the setting (default off).
3. Provider, lock screen, Settings card, tests.
4. Manual Android checklist, then a release build.
