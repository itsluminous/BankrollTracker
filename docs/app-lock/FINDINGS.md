# App lock: findings (Phase 1, design only)

## Outcome
PersonalFinance does not lock the app. It masks amounts behind an eye button and checks the phone's screen lock through the browser's WebAuthn API, and that check lets the amounts through in every failure case except a user cancel. Copied into the BankrollTracker Android app it would most likely reveal balances with no prompt at all. The app-lock design worker recommends a full-screen lock after time away, driven by a small native prompt plugin, kept separate from the vault, and held back while a bank refresh runs.

## How PersonalFinance does it (LIVE, HEAD 4b151ff; added in 0bc7646)
- **API:** a throwaway `navigator.credentials.create` with `userVerification: 'required'` ([balance-visibility.tsx:80-101](/Users/kupraki/repo/PersonalFinance/components/balance-visibility.tsx:80)). No npm dependency.
- **Where it asks:** only on touch screens, `(pointer: coarse)` ([:65-66](/Users/kupraki/repo/PersonalFinance/components/balance-visibility.tsx:65)). Desktop and laptop browsers reveal with no prompt.
- **When it hides:** amounts are hidden on every load ([:114](/Users/kupraki/repo/PersonalFinance/components/balance-visibility.tsx:114)) and hide again 15 minutes after a reveal ([:17](/Users/kupraki/repo/PersonalFinance/components/balance-visibility.tsx:17)). The expiry sits in sessionStorage, so a reload inside the window stays revealed ([:143-159](/Users/kupraki/repo/PersonalFinance/components/balance-visibility.tsx:143)). Leaving the app does not hide them ([:163-180](/Users/kupraki/repo/PersonalFinance/components/balance-visibility.tsx:163)).
- **No screen lock set up:** reveals ([:73-75](/Users/kupraki/repo/PersonalFinance/components/balance-visibility.tsx:73)). No secure context or no API: reveals ([:68-70](/Users/kupraki/repo/PersonalFinance/components/balance-visibility.tsx:68)). Any error other than a cancel: reveals ([:108-109](/Users/kupraki/repo/PersonalFinance/components/balance-visibility.tsx:108)).
- **Render:** data stays on screen; only amounts are swapped for `₹ ••••••` ([:20](/Users/kupraki/repo/PersonalFinance/components/balance-visibility.tsx:20)).
- **Web version:** it is web only (Next.js, no Capacitor, no android folder).
- **FLAG_SECURE:** none, because there is no Android project.

## Mapping onto BankrollTracker
- **Vault:** keep separate (LIVE). The vault guards stored bank logins, not balances, which come from Supabase whenever kupraki is signed in ([app-providers.tsx:20-27](/Users/kupraki/repo/BankrollTracker.worktrees/app-lock/src/components/app-providers.tsx:20)). Its unused `DeviceUnlock` seam ([vault-context.ts:14-19](/Users/kupraki/repo/BankrollTracker.worktrees/app-lock/src/components/vault/vault-context.ts:14)) can later reuse the same native prompt plugin.
- **Supabase auth:** the lock sits inside the signed-in area only; the login page is not locked.
- **Running refresh:** the lock must cover the screen, not unmount it, because the refresh controller and any OTP or captcha wait live in React state (INFERRED from [refresh-button.tsx:56-81](/Users/kupraki/repo/BankrollTracker.worktrees/app-lock/src/components/refresh/refresh-button.tsx:56)). A lock that falls due during a refresh waits until the refresh ends.
- **Bank WebView:** it is a native window drawn above the app WebView ([BankWebViewController.java:803-816](/Users/kupraki/repo/BankrollTracker.worktrees/app-lock/android/app/src/main/java/com/itsluminous/bankroll/bankwebview/BankWebViewController.java:803)), so a web lock screen cannot cover it (INFERRED). FLAG_SECURE, set natively, hides both from recent apps and screenshots.
- **Dependencies PersonalFinance uses that this app lacks:** none. Its approach adds no npm package.
- **Dependency the recommended design needs (kupraki's approval):** `androidx.biometric:biometric:1.4.0`, Apache-2.0, latest stable on Google Maven (LIVE). It pulls `kotlin-stdlib 2.2.20` into a Java app. Alternatives: `1.1.0` (Apache-2.0, no Kotlin), or no library at all using the framework prompt on Android 11+ and `KeyguardManager` on Android 7-10.

## Confidence
HIGH for the PersonalFinance behaviour and the fail-open result. MEDIUM for the Android-specific claims marked INFERRED.

## Falsifier status
RAN. The PersonalFinance check was copied verbatim and run under seven simulated environments with Node 24, outside PersonalFinance. It revealed in six of seven; only a user cancel kept amounts hidden (`probe-output.txt`).

## Decisions to evaluate
- Full-screen lock rather than masked amounts. If overruled, every screen that prints an amount needs masking, and the bank window is left uncovered.
- Lock separate from the vault. If overruled, one prompt would also unlock bank logins.
- A lock that falls due during a refresh waits for the refresh to end. If overruled, a lock would hide an OTP or captcha prompt mid-login.
- The lock fails closed: no screen lock means the setting cannot be turned on, and a removed screen lock asks for the account password. If overruled, it behaves like PersonalFinance.
- Desktop browser lock is off by default. If overruled, laptop users get a prompt each visit.

## Open questions (default taken)
- Timeout length: default 5 minutes, choices 0/1/5/15.
- Lock on cold start even inside the timeout: default yes.
- Capacitor's own Kotlin version is unchecked: default, the implementer runs a Gradle dependency report before adding 1.4.0, and falls back to 1.1.0 on a clash.

## Alternatives rejected
- Copy PersonalFinance as is: fails open in the Android WebView.
- WebAuthn inside the Android WebView: needs `androidx.credentials` 1.6.0-beta02 (a beta) and an uncertain rpId for `https://localhost`.
- Lock every time the app is left (Option 3 in the mockups): kept as an option, not recommended, because quick switches to an OTP SMS would prompt each time.

## Evidence
- `FINDINGS.md`, `DESIGN.md`, `app-lock-mockups.html`
- `app-lock-mockups-recommended.png`
- `probe-output.txt`, `probe.mts`, `pf-verify-owner.mts`

## Residuals
- The Android behaviour was not run on a phone.
- Mockup frames are 360 px phone and 1100 px desktop.
