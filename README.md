# Balance Tracker

[![CI](https://github.com/itsluminous/BankrollTracker/actions/workflows/ci.yml/badge.svg)](https://github.com/itsluminous/BankrollTracker/actions/workflows/ci.yml)
[![CD](https://vercelbadge.vercel.app/api/itsluminous/BankrollTracker)](https://vercel.com)
[![Next.js](https://img.shields.io/badge/Next.js-15.5.9-black?logo=next.js)](https://nextjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue?logo=typescript)](https://www.typescriptlang.org/)

Balance Tracker is a modern, responsive web application designed to help you effortlessly manage and visualize your financial data. Track your bank account balances and fixed deposits with an intuitive interface and get insights from a trend graph.

Live app: [Balance Tracker](https://my-balance-tracker.vercel.app/)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/itsluminous/BankrollTracker&env=NEXT_PUBLIC_SUPABASE_URL,NEXT_PUBLIC_SUPABASE_ANON_KEY,NEXT_PUBLIC_APP_URL)

## Screenshots

The screenshots use made-up accounts and amounts.

<table>
  <tr>
    <td align="center" width="25%"><img src="docs/screenshots/phone-dashboard-light.png" alt="Daily view with an account's FD maturity list open" width="200"/><br/>Daily view: accounts and FDs</td>
    <td align="center" width="25%"><img src="docs/screenshots/phone-dashboard-dark.png" alt="Daily view in dark mode" width="200"/><br/>Dark mode</td>
    <td align="center" width="25%"><img src="docs/screenshots/phone-calendar-light.png" alt="Date picker with the days that have records marked" width="200"/><br/>Pick a date; recorded days are marked</td>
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

## Supabase Setup

This project uses Supabase for data storage and authentication. To set up your Supabase project:

1.  **Create a New Project**: Go to [Supabase](https://supabase.com/) and create a new project.
2.  **Get Project URL and Anon Key**: After creating your project, navigate to `Settings > API` to find your `Project URL` and `Anon Public` key.
3.  **Set up Database Schema**:
    *   Go to `SQL Editor` in your Supabase project.
    *   Create the `daily_records`, `accounts`, and `fixed_deposits` tables, and set up Row Level Security (RLS) policies by executing the SQL commands from the `DB_Setup.sql` file in this repository.
    *   Its last section schedules a nightly job (Supabase Cron, `pg_cron`, available on the Free plan) that deletes refresh history older than 10 days. Balances, deposits and settings are never purged. An existing project runs `supabase/migrations/20261209000000_purge_refresh_history.sql` instead; see [docs/purge-refresh-history.md](docs/purge-refresh-history.md).
4.  **Enable Email Authentication**:
    *   Go to `Authentication > Providers`.
    *   Enable `Email` as an authentication provider.

## Environment Variables

You need to set the following environment variables for the application to connect to Supabase and for proper password reset redirects:

*   `NEXT_PUBLIC_SUPABASE_URL`: Your Supabase Project URL.
*   `NEXT_PUBLIC_SUPABASE_ANON_KEY`: Your Supabase Anon Public Key.
*   `NEXT_PUBLIC_APP_URL`: The public URL of your deployed application (e.g., `https://my-balance-tracker.vercel.app`). This is used for password reset email redirects.

For local development, create a `.env.local` file in the root of your project and add these variables:

```
NEXT_PUBLIC_SUPABASE_URL="YOUR_SUPABASE_PROJECT_URL"
NEXT_PUBLIC_SUPABASE_ANON_KEY="YOUR_SUPABASE_ANON_PUBLIC_KEY"
NEXT_PUBLIC_APP_URL="http://localhost:3000" # Or your local development URL
```

## Getting Started

To run the development server locally, use the following command in your terminal:
```bash
npm run dev
```
Open the local URL provided in the output (e.g., `http://localhost:3000`) in your browser to see the application.

## Testing

This project uses [Jest](https://jestjs.io/) and [React Testing Library](https://testing-library.com/docs/react-testing-library/intro/) for component testing. To run the tests, use the following command:

```bash
npm run test -- --coverage
```

## Linting and Type Checking

This project uses [ESLint](https://eslint.org/) for linting and [TypeScript](https://www.typescriptlang.org/) for type checking. To run the linter and type checker, use the following commands:

```bash
npm run lint
npm run typecheck
```

## Core Features

-   **Calendar View**: A clean calendar interface to select dates and see which days have recorded data at a glance.
-   **Trend Graph**: Visualize your total balance over time. Pinch with two fingers, ctrl+scroll or pinch the trackpad, or use the zoom buttons on desktop, to zoom between day, week, month and year. A week, month or year shows its closing balance, the last record in that period; a badge in the card header names the level and the dates on screen.
-   **Daily View Layout**: A detailed daily view that displays account and Fixed Deposit (FD) details in collapsible, easy-to-read sections.
-   **Data Entry Form**: An intuitive form for entering your financial data. It comes pre-filled with the previous day's data to speed up entry and includes validation for matured FDs.
-   **Bank Refresh (Android app)**: The Android app opens HDFC and PNB internet banking and reads today's balances and FDs. You type the login on the bank page, or let the app fill it from your saved bank logins. The signed APK is on the [Releases](https://github.com/itsluminous/BankrollTracker/releases) page. A summary lists what was updated and what failed and why, and Settings > Refresh logs keeps runs from the last 10 days that did not finish. The web app shows the balances the phone refreshed.
-   **Settings**: Bank logins (usernames and passwords are encrypted in a vault you unlock with a passphrase, or a fingerprint on the phone), an app lock, and the refresh logs.
-   **Responsive Design**: A clean and modern UI that works seamlessly on both desktop and mobile devices.

## Tech Stack

-   **Framework**: [Next.js](https://nextjs.org/) (with App Router)
-   **UI**: [React](https://react.dev/), [ShadCN UI](https://ui.shadcn.com/), [Tailwind CSS](https://tailwindcss.com/)
-   **Charts**: [Recharts](https://recharts.org/)
-   **State Management**: React Hooks
-   **Data Storage**: [Supabase](https://supabase.com/) (PostgreSQL database with authentication and real-time capabilities).
-   **Testing**: [Jest](https://jestjs.io/), [React Testing Library](https://testing-library.com/)
