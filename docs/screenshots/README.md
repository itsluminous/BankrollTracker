# README screenshots

These images come from the dev-only preview pages, which show the app with made-up data.

- The preview pages exist only under `npm run dev`.
- `next build` never includes them.

To take them again:

1. In `next.config.ts`, set `devIndicators: false` for that run only. This keeps the Next.js badge out of the picture. Do not commit the change.
2. Run `npm run dev`.
3. Capture each URL below.
   - Phone shots: a 390x844 viewport at 2x scale.
   - Desktop shots: 1280x800 at 1x.

| File | URL |
|---|---|
| phone-dashboard-light.png | `/dev/dashboard-preview?theme=light&badge=idle&fds=open` |
| phone-dashboard-dark.png | `/dev/dashboard-preview?theme=dark&badge=idle&fds=open` |
| phone-calendar-light.png | `/dev/dashboard-preview?theme=light&view=calendar&badge=idle` |
| phone-trend-month-light.png | `/dev/dashboard-preview?theme=light&view=trend&history=long&badge=idle`, then press `-` on the focused graph until the badge says Month |
| phone-refresh-summary-light.png | `/dev/refresh-preview?state=summary&theme=light`, once `document.body.dataset.previewReady` is `summary` |
| phone-settings-light.png | `/dev/settings-preview?page=hub&theme=light` |
| phone-refresh-logs-dark.png | `/dev/settings-preview?page=refresh-logs&logs=sample&platform=android&theme=dark` |
| desktop-dashboard-light.png | `/dev/dashboard-preview?theme=light&badge=idle&fds=open` |
| desktop-trend-week-dark.png | `/dev/dashboard-preview?theme=dark&view=trend&history=long&badge=idle`, then press `-` until the badge says Week |

Notes:

- `badge=idle` hides the refresh status dot on the menu. Without it, the preview shows the "last refresh partly failed" dot.
- The refresh log times are relative to the capture time, so that image changes each time you take it.
