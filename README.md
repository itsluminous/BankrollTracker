# Balance Tracker

[![CI](https://github.com/itsluminous/BankrollTracker/actions/workflows/ci.yml/badge.svg)](https://github.com/itsluminous/BankrollTracker/actions/workflows/ci.yml)
[![CD](https://vercelbadge.vercel.app/api/itsluminous/BankrollTracker)](https://vercel.com)
[![Next.js](https://img.shields.io/badge/Next.js-15.5.9-black?logo=next.js)](https://nextjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue?logo=typescript)](https://www.typescriptlang.org/)

Balance Tracker records your bank balances and fixed deposits (FDs), one day at a time.
It shows each day's accounts and a trend of your total balance.
The Android app can also read today's balances from your bank's internet banking.

Live app: [Balance Tracker](https://my-balance-tracker.vercel.app/)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/itsluminous/BankrollTracker&env=NEXT_PUBLIC_SUPABASE_URL,NEXT_PUBLIC_SUPABASE_ANON_KEY,NEXT_PUBLIC_APP_URL)

## Screenshots

The screenshots use made-up accounts and amounts.

<table>
  <tr>
    <td align="center" width="25%"><img src="docs/screenshots/phone-dashboard-light.png" alt="Daily view with an account's FD maturity list open" width="200"/><br/>Daily view: accounts and FDs</td>
    <td align="center" width="25%"><img src="docs/screenshots/phone-dashboard-dark.png" alt="Daily view in dark mode" width="200"/><br/>Dark mode</td>
    <td align="center" width="25%"><img src="docs/screenshots/phone-calendar-light.png" alt="Date picker with the days that have records marked" width="200"/><br/>Pick a date. Recorded days are marked</td>
    <td align="center" width="25%"><img src="docs/screenshots/phone-trend-month-light.png" alt="Balance trend at the Month zoom level" width="200"/><br/>Balance trend, zoomed out to months</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/phone-refresh-summary-light.png" alt="Summary after a bank refresh with one failed login" width="200"/><br/>Bank refresh summary (Android app)</td>
    <td align="center"><img src="docs/screenshots/phone-settings-light.png" alt="Settings list" width="200"/><br/>Settings</td>
    <td align="center"><img src="docs/screenshots/phone-refresh-logs-dark.png" alt="Refresh logs of runs that did not finish" width="200"/><br/>Refresh logs (Android app)</td>
    <td></td>
  </tr>
</table>

<table>
  <tr>
    <td align="center" width="50%"><img src="docs/screenshots/desktop-dashboard-light.png" alt="Daily view on a desktop browser" width="400"/><br/>Desktop: daily view</td>
    <td align="center" width="50%"><img src="docs/screenshots/desktop-trend-week-dark.png" alt="Balance trend at the Week zoom level in dark mode on a desktop browser" width="400"/><br/>Desktop: trend by week, with zoom buttons</td>
  </tr>
</table>

## What it does

- Records each day's accounts: holder, bank, account number, balance and FDs.
- Shows one day at a time, with each account's FD maturity list.
- Marks the days that have records in the date picker.
- Draws a trend graph of the total balance.
- Reads today's balances and FDs from HDFC and PNB internet banking (Android app only).
- Keeps saved bank logins encrypted in a vault that only your passphrase opens.

## Web app and Android app

Both use the same account and the same data.

- Web app: open the live link above in any browser.
  - You add each day by hand.
  - It shows the balances the phone refreshed, and the status of the last refresh.
- Android app: install the signed APK from the [Releases](https://github.com/itsluminous/BankrollTracker/releases) page.
  - It does everything the web app does.
  - It also runs the bank refresh.
  - Android may ask you to allow installs from your browser or file manager.

## Daily view, entry and trend

- The daily view shows the total balance and each account.
  - Each account opens to show its FDs and their maturity dates.
  - A matured FD is marked.
- **Add Record** opens a form for a new day.
  - It starts with the previous day's accounts and FDs, so you change only what moved.
  - It warns about FDs that have matured.
- The trend graph shows the total balance over time.
  - Zoom between Day, Week, Month and Year.
  - On a phone, pinch with two fingers.
  - On a computer, use Ctrl + scroll, a trackpad pinch, the zoom buttons, or the + and - keys.
  - A week, month or year shows its closing balance, which is the last record in that period.
  - A badge in the card header names the zoom level and the dates on screen.

## Bank refresh (Android app)

The refresh opens each bank's internet banking page inside the app.
The page stays on screen, so you can watch what the app does.

- Banks: HDFC and PNB.
- Each saved login has one of three login modes:
  - "I type the login": you type the username and password on the bank page. New logins start here.
  - "Fill my login, I tap Login": the app fills both fields, and you tap the bank's Login button.
  - "Fully automatic": the app fills in and logs in. It asks you only when the bank needs you.
- OTP:
  - When the bank's SMS arrives, Android shows it and asks you to tap Allow. The app then fills the code for you to check.
  - The app has no SMS permission. It sees only the one message you allow.
  - You can also type the code, for example when it went to another phone.
  - You have 5 minutes to enter it.
- CAPTCHA:
  - The app shows the bank's CAPTCHA picture, and you type the characters.
  - Some pages ask you to type it on the bank page itself.
- Security prompts:
  - Some banks show a prompt when they suspect automation.
  - The app then clicks nothing and stops the refresh.
  - That login goes back to "I type the login" for 7 days.
- Lockout guard: after a rejected password, a wrong CAPTCHA or a locked account, the app does not enter that password again until you check it.
- The screen stays on while a refresh runs. The power button still turns it off.
- At the end, a summary shows what was updated, what failed and why.
  - "Retry failed only" runs only the steps that did not finish.
  - "Full refresh" runs every login again.
- What gets saved:
  - A refresh updates an account only if it is already on a recent day, with the same bank, holder and last 4 digits.
  - Add a new account once by hand. Later refreshes keep it up to date.
  - An account that was not updated keeps its earlier value for today.

## Settings

Open Settings from the menu. It has four pages.

### Bank logins

- Add a login per bank and holder: username, password and the accounts in it (last 4 digits, Savings or Current, and FDs).
- The username and password are encrypted on your device before they are saved.
- Pick the login mode here.

### App lock

- On the phone, the app locks with the phone's screen lock: fingerprint, face or PIN.
- You choose how long the app can be away before it locks: Immediately, 1, 5 or 15 minutes. The default is 5 minutes.
- While the lock is on, the recent-apps preview is blank and screenshots are blocked.
- A refresh in progress is never interrupted. A lock that falls due waits until the refresh ends.
- In a desktop browser, "Also lock in desktop browsers" uses Touch ID or Windows Hello. It is off by default.

### Vault

- The vault passphrase unlocks your saved bank logins. It is not your Balance Tracker password.
- It needs at least 14 characters and must differ from your login password.
- The vault locks after 15 minutes without use. With "Keep unlocked for 15 minutes" off, it locks after 2 minutes without use, or when you leave the page.
- Nobody can recover a forgotten passphrase. A reset deletes the saved logins and keeps all balances.
- The passphrase is the only way to unlock the vault. A fingerprint unlock for the vault is not built yet.

### Refresh logs

- The page lists the refreshes of the last 10 days that did not finish.
- A log holds no name, account number, balance, password or code.
- You see the exact text before you share, copy or download it.
- The phone keeps a detailed log. A browser can share the step list only.

## More features

- Dark mode: the menu has a Theme choice of System, Light or Dark.
- Share a day: the Copy button on a day copies a link to that day and its balance details, ready to paste into WhatsApp.
  - The link looks like `https://my-balance-tracker.vercel.app/?date=2026-11-28`.
- App Links: on Android, a link to `my-balance-tracker.vercel.app` opens the app on that day.
  - If that day has no balances, the app shows the nearest or latest day that has them, and says so.
  - Sign-in links, such as a password reset, still open in the browser.
- Languages: English and Hindi. Switch in the footer.
- Nightly purge: a database job deletes refresh history older than 10 days, every night at 03:00 IST.
  - It never deletes balances, deposits or settings.
  - See [purge-refresh-history](docs/purge-refresh-history.md).

## Set up your own copy

### Supabase

The app keeps its data in [Supabase](https://supabase.com/) and uses its email sign-in.

1. Create a Supabase project. It needs Postgres 15 or later.
2. Open **Settings > API**. Copy the **Project URL** and the **anon public** key.
3. Create the database.
   - For a new project, open the **SQL Editor** and run all of `DB_Setup.sql`.
   - It creates the tables and their row-level security, the bank refresh tables, and the nightly purge job.
   - For an existing project, run the files in `supabase/migrations` that it does not have yet, in date order. Each one has a rollback note in `supabase/`.
4. Open **Authentication > Providers** and turn on **Email**.

The purge job uses Supabase Cron (`pg_cron`), which the Free plan includes.

### Environment variables

Set these for the web app (in Vercel) and in `.env.local` for local work:

- `NEXT_PUBLIC_SUPABASE_URL`: the Supabase Project URL.
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`: the Supabase anon public key. Never use the service_role key.
- `NEXT_PUBLIC_APP_URL`: the public URL of the web app, for password reset emails. For local work, use the address that `npm run dev` prints.

The Android release build gets the two Supabase values from GitHub Actions secrets. See [android-release](docs/android-release.md).

## Development

```bash
npm ci
npm run dev          # http://localhost:3000
npm run lint
npm run typecheck
npm test             # add -- --coverage for a coverage report
bash .github/scripts/test-publish-release.sh   # tests the release publish script
```

- `npm run build` makes the static export in `out/`.
- `npm run build:android` builds that export and copies it into the Android project.
- For a debug APK to test on a phone, see [android-debug](docs/android-debug.md).
- `npm run dev` also serves preview pages under `/dev` with made-up data. See [docs/screenshots](docs/screenshots/README.md).
- Tests use [Jest](https://jestjs.io/) and [React Testing Library](https://testing-library.com/).
- CI runs on every push and pull request to `master`.
  - The web job runs lint, typecheck, the tests, the publish script test and the static build.
  - The Android job builds the app and runs its unit tests and lint.
  - It also checks that the release APK has no debug-only code.

## How to release

The release notes go in the message of an annotated tag. They are not kept in the repository.

1. Write the notes in a Markdown file, for example `notes.md`.
2. Create the tag:
   ```bash
   git tag -a v1.2.3 --cleanup=verbatim -F notes.md
   ```
   - `--cleanup=verbatim` keeps Markdown headings. Git's default cleanup deletes every line that starts with `#`.
   - Do not put a line that starts with `-----BEGIN` in the notes. Git reads `-----BEGIN PGP SIGNATURE-----`, `-----BEGIN SSH SIGNATURE-----`, `-----BEGIN PGP MESSAGE-----` and `-----BEGIN SIGNED MESSAGE-----` as the start of a signature, and the notes stop there.
3. Check the notes the release will get:
   ```bash
   bash .github/scripts/release-notes-from-tag.sh v1.2.3 /tmp/notes-preview.md
   ```
4. Push the tag: `git push origin v1.2.3`.

The release workflow then runs:

1. If the `android-release` environment has a required reviewer, it waits for approval.
2. It builds and signs the APK.
3. It publishes the GitHub Release with the APK and `SHA256SUMS`.

The tag message becomes the release text.
A lightweight tag, or an empty message, gets GitHub's generated notes.
A version such as `v1.2.3-rc.1` is marked as a prerelease.

Setup, secrets and the full rules are in [android-release](docs/android-release.md).

## Tech stack

- Framework: [Next.js](https://nextjs.org/) with the App Router, as a static export
- UI: [React](https://react.dev/), [ShadCN UI](https://ui.shadcn.com/), [Tailwind CSS](https://tailwindcss.com/)
- Charts: [Recharts](https://recharts.org/)
- Android: [Capacitor](https://capacitorjs.com/), with native plugins for the bank pages, the app lock, the theme, App Links, keeping the screen on, and sharing refresh logs
- Data and sign-in: [Supabase](https://supabase.com/) (PostgreSQL)
- Tests: [Jest](https://jestjs.io/), [React Testing Library](https://testing-library.com/)

## More docs

- [android-release](docs/android-release.md): signing, secrets, App Links and the release page.
- [android-debug](docs/android-debug.md): build and install a debug APK.
- [purge-refresh-history](docs/purge-refresh-history.md): the nightly purge job.
- [app-lock design](docs/app-lock/DESIGN.md): how the app lock works.
- [screenshots](docs/screenshots/README.md): how to take the README screenshots again.
- [automation](automation/README.md): the older desktop script that reads bank balances.
- Rollback notes for each database migration are in `supabase/`.
