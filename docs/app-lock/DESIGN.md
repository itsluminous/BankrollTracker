# App lock: design

Status: implemented.

## 1. Goal and non-goals

Goal:

- On the Android app, balances stay hidden from someone who holds an unlocked phone, sees a recent-apps preview or takes a screenshot.
- Only the phone's own screen lock opens the app: fingerprint, face, PIN, pattern or password.
- The web app has the same lock as an opt-in, in browsers with a platform authenticator.

Non-goals:

- Encrypting Supabase data on the device. The Supabase session stays as it is.
- Replacing the vault passphrase. The vault still guards the bank logins on its own.
- Locking the sign-in page.

## 2. Behaviour

| Event | Behaviour |
|---|---|
| Cold start, lock on | The lock screen shows before any balance renders. The system prompt opens by itself. |
| App hidden, back within the timeout | No lock. |
| App hidden, back after the timeout | The lock screen shows on return, and the prompt opens by itself. |
| Timeout set to "Immediately" | Any return from the background locks. |
| App in the background | An opaque cover hides the app, unless a refresh runs. |
| Prompt cancelled | The lock screen stays, with an Unlock button. |
| Too many failed tries (system lockout) | A message shows. Unlock works again later. Sign out stays available. |
| Lock falls due during a refresh | The lock waits. It shows when the refresh ends. |
| Screen lock removed from the phone after the setting was turned on, or the platform authenticator gone in a browser | The lock screen asks for the Balance Tracker account password. It checks it with a throwaway client, so the app's session is untouched. It then offers to turn the app lock off. It never opens without a check. |
| No screen lock on the phone | The setting cannot be turned on. It says "Set up a screen lock on this phone first." |
| Another user signs in, or a session comes back by itself | The app locks. A sign-in never opens the lock. |

Timeout choices: Immediately, 1 minute, 5 minutes (the default) and 15 minutes.

## 3. Components

### 3.1 Native plugin (Android)

- Code: `AppLockPlugin`, registered in `MainActivity`.
- It keeps no secret and no lock state. The page owns both.

| Method | Result |
|---|---|
| `isAvailable()` | `{ available: true }`, or `{ available: false, reason: 'NO_SCREEN_LOCK' or 'UNSUPPORTED' }` |
| `authenticate({ title, subtitle })` | Resolves `{ ok: true }` only from a successful prompt. Every other end rejects: `CANCELLED`, `LOCKOUT`, `NO_SCREEN_LOCK` or `ERROR`. |
| `setSecureWindow({ enabled })` | Sets or clears `FLAG_SECURE` on the app's window, and stores the choice for the next launch. |

- A second `authenticate()` while a prompt is open is refused, and the open prompt is cancelled.
- The plugin fails closed. No error path ever resolves `ok`.

### 3.2 Prompt

- Library: `androidx.biometric:biometric:1.4.0` (Apache-2.0), set in `android/variables.gradle`.
- Android 11 and later: `BIOMETRIC_STRONG | DEVICE_CREDENTIAL`.
- Android 9 and 10: `BIOMETRIC_WEAK | DEVICE_CREDENTIAL`, with the system prompt.
- Below Android 9: the library's fingerprint dialog, with the phone's PIN screen as the fallback.
- `AppLockCodes` holds these rules and the error mapping, so plain JUnit tests them.

### 3.3 Web authenticator (browser)

- Code: `web-authenticator.ts`. It is used only outside the Android app, when "Also lock in desktop browsers" is on.
- Available when the page is a secure context and the browser has a user-verifying platform authenticator.
- Each unlock creates a throwaway, non-discoverable WebAuthn credential with user verification required. Nothing is stored or sent.
- Only a resolved credential whose data says the user was verified unlocks. Every error keeps the lock, a cancel included.
- It is a privacy screen, not security. Anyone with the browser's devtools can remove it.
- The setting's help text says that it hides balances on this browser until you confirm it is you. It does not say that devtools can remove the lock.

### 3.4 AppLockProvider (React)

- Code: `app-lock-provider.tsx`, with its state machine in `machine.ts`.
- It sits in `app-providers.tsx`, inside the signed-in tree and around `VaultProvider`.

States:

```
type AppLockState =
  | { status: 'disabled' }
  | { status: 'unlocked'; hiddenAt: number | null }
  | { status: 'locked'; reason: 'cold-start' | 'timeout' }
  | { status: 'pending-lock' }   // lock due, refresh running
```

Rules:

- Children always render and are never unmounted. The refresh and any OTP or CAPTCHA wait live in that tree.
- When locked, an opaque lock screen sits on top, and the rest of the page is inert.
- The first state comes from the stored setting before the first render, so no balance frame paints first.
- Time away comes from `document.visibilitychange` and the wall clock, not a running timer. A suspended WebView still locks on its return. A clock that runs backwards locks.
- A lock that falls due while a refresh runs goes to `pending-lock`. It locks when `refresh-activity.ts` reports the refresh is over. The refresh is never stopped or paused.
- While locked, the native bank page is hidden (`lock-cover.ts`), because an HTML lock screen cannot cover a native view.
- On entering `locked`, the prompt opens once. After a cancel it waits for the Unlock button.
- Sign out on the lock screen signs out this device's session only.
- A change of signed-in user locks the app.

### 3.5 Recent apps and screenshots

- While the app lock is on, the app's window has `FLAG_SECURE`.
- Android then shows a blank recent-apps preview and blocks screenshots and screen recording.
- The flag covers the bank pages of a refresh too. A dialog a bank page opens copies the flag (`SecureWindow`).
- `MainActivity` sets the flag before the first frame, from a stored native copy of the setting (`app_lock_enabled`).
- Turning the lock off clears the flag at once.
- There is no "Allow screenshots" switch. Android 13 and later could hide only the recents preview, if one is ever wanted.

### 3.6 Vault

- The app lock and the vault are separate. Passing one never opens the other.
- `VaultProvider` has a `deviceUnlock` seam (`vault-context.ts`) for a fingerprint unlock of the vault.
- `app-providers.tsx` passes no `deviceUnlock` yet, so the vault opens only with its passphrase.

## 4. Settings

- The App lock page is `/settings/app-lock`. Its control is `app-lock-card.tsx`.

| Row | Control | Help text |
|---|---|---|
| Lock with the phone's screen lock (Android app) | Switch | Fingerprint, face or PIN, as when you unlock the phone. Balances are also hidden in recent apps, and screenshots are blocked. |
| Lock after the app is away for | Select: Immediately, 1, 5 or 15 minutes | A refresh in progress is never interrupted. |
| Also lock in desktop browsers (web, off by default) | Switch | Uses Touch ID or Windows Hello where the computer has it. Hides balances on this browser until you confirm it is you. |

- Turning either switch on or off needs a successful prompt first. Nothing changes without it.
- Storage: `bankroll-app-lock` in `localStorage`, as `{ enabled, timeoutMs, desktop }`. It is a preference, not a secret.
- A stored value that cannot be read counts as "on", so damaged storage never opens the app.
- The strings are under `appLock` in `src/locales`.

## 5. Lock screen

- Code: `lock-screen.tsx`. It follows Option 2 of `app-lock-mockups.html`.
- It shows the wallet icon, "Balance Tracker", "Locked. Unlock with your fingerprint, face or screen lock.", an Unlock button and a Sign out link.
- It uses the app's own tokens, so it works in light and dark themes.

## 6. Tests

- Jest tests: `machine.test.ts`, `settings.test.ts`, `authenticator.test.ts`, `web-authenticator.test.ts`, `refresh-activity.test.tsx`, `app-lock-provider.test.tsx` and `app-lock-card.test.tsx`.
- They cover cold start, the timeout, the refresh hold, children staying mounted, every rejection keeping the lock, and the settings switches.
- JUnit: `AppLockCodesTest`.
- Instrumented: `SecureWindowInstrumentedTest`.

## 7. Why it works this way

The lock was designed after a look at the PersonalFinance app's balance hiding. That approach did not fit:

- It only masks amounts, and it reveals them on every failure except a user cancel.
- A probe of its check under seven simulated cases revealed amounts in six (`evidence/probe-output.txt`).

Decisions the owner made on 2026-12-09:

- Lock the whole app after time away, rather than mask amounts behind an eye button.
- Use the Android biometric library.
- Keep balances out of the recent-apps screen.

Choices made in the design:

- The lock is separate from the vault. Otherwise one prompt would also unlock the bank logins.
- A due lock waits for a running refresh. Otherwise it would hide an OTP or CAPTCHA prompt mid-login.
- The lock fails closed. No screen lock means it cannot be turned on, and a removed screen lock asks for the account password.
- The desktop lock is off by default, so laptop users get no prompt on each visit.
- Recents and screenshots are blocked together.

Rejected:

- Copying PersonalFinance as is, because it fails open.
- WebAuthn inside the Android WebView, because it needed a beta `androidx.credentials` and an unclear rpId for `https://localhost`.

The probe and the mockups are in `docs/app-lock/` and `docs/app-lock/evidence/`.
