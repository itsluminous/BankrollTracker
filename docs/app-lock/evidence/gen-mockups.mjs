// Generates app-lock-mockups.html: static, self-contained (no scripts, no external loads).
// Tokens are copied from src/app/globals.css (:root and .dark); classes mirror the app's
// shadcn Button/Card/Switch/Badge styles.
import { writeFileSync } from 'node:fs';

const ic = (body, cls = 'i') =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const I = {
  wallet: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  finger: '<path d="M2 12C2 6.5 6.5 2 12 2a10 10 0 0 1 8 4"/><path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2"/><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02"/><path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4"/><path d="M8.65 22c.21-.66.45-1.32.57-2"/><path d="M14 13.12c0 2.38 0 6.38-1 8.88"/><path d="M2 16h.01"/><path d="M21.8 16c.2-2 .131-5.354 0-6"/><path d="M9 6.8a6 6 0 0 1 9 5.2c0 .47 0 1.17-.02 2"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="12" cy="5" r="1"/><circle cx="12" cy="19" r="1"/>',
  trend: '<path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  bank: '<rect width="20" height="12" x="2" y="6" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/>',
  piggy: '<path d="M19 5c-1.5 0-2.8 1.4-3 2-3.5-1.5-11-.3-11 5 0 1.8 0 3 2 4.5V20h4v-2h3v2h4v-4c1-.5 1.7-1 2-2h2v-4h-2c0-1-.5-1.5-1-2V5z"/><path d="M2 9v1c0 1.1.9 2 2 2h1"/>',
};

const HID = '₹ ••••••';
const amt = (v, masked) => (masked ? HID : v);

function header({ desktop, eye, eyeLabel }) {
  const eyeBtn = eye
    ? desktop
      ? `<span class="btn ghost">${ic(I.eye)} ${eyeLabel}</span>`
      : `<span class="btn ghost icon">${ic(I.eye)}</span>`
    : '';
  const refresh = desktop ? `<span class="btn outline">${ic(I.refresh)} Refresh</span>` : `<span class="btn outline icon">${ic(I.refresh)}</span>`;
  const trend = desktop ? `<span class="btn outline">${ic(I.trend)} Trend</span>` : '';
  return `<div class="hdr"><div class="brand">${ic(I.wallet, 'i lg primary')}<span>Balance Tracker</span></div><div class="row g2">${eyeBtn}${refresh}${trend}<span class="btn ghost icon">${ic(I.more)}</span></div></div>`;
}

function daily(masked) {
  return `<div class="card pad"><div class="muted lg">Total Balance</div><div class="big primary-t">${amt('₹ 12,48,300.00', masked)}</div>
  <div class="acct"><div class="acct-h"><span class="semi">Asha - HDFC</span><span class="muted mono sm">••4821</span>${ic(I.chevron, 'i muted')}</div>
  <div class="row g3 wrap"><div class="tile"><div class="muted sm">${ic(I.bank, 'i sm')} Balance</div><div class="mid">${amt('₹ 2,41,560.00', masked)}</div></div>
  <div class="tile"><div class="muted sm">${ic(I.piggy, 'i sm')} Fixed Deposits</div><div class="mid">${amt('₹ 6,00,000.00', masked)}</div></div></div></div>
  <div class="acct"><div class="acct-h"><span class="semi">Ravi - PNB</span><span class="muted mono sm">••0937</span>${ic(I.chevron, 'i muted')}</div>
  <div class="row g3 wrap"><div class="tile"><div class="muted sm">${ic(I.bank, 'i sm')} Balance</div><div class="mid">${amt('₹ 1,06,740.00', masked)}</div></div>
  <div class="tile"><div class="muted sm">${ic(I.piggy, 'i sm')} Fixed Deposits</div><div class="mid">${amt('₹ 3,00,000.00', masked)}</div></div></div></div></div>`;
}

function calendar() {
  let cells = '';
  for (let d = 1; d <= 31; d++) cells += `<span class="${[3, 9, 15, 22, 28].includes(d) ? 'has' : ''}${d === 9 ? ' sel' : ''}">${d}</span>`;
  return `<div class="card pad"><div class="semi">December 2026</div><div class="cal">${cells}</div></div>`;
}

function dashboard({ desktop, masked, eye }) {
  const body = desktop
    ? `<div class="dgrid">${calendar()}${daily(masked)}</div>`
    : `<div class="pbody">${daily(masked)}</div>`;
  return `${header({ desktop, eye, eyeLabel: 'Show balances' })}${body}`;
}

/** Android's own BiometricPrompt sheet (drawn by the system, not the app). */
function systemSheet(title, sub) {
  return `<div class="scrim"></div><div class="sheet"><div class="sheet-t">${title}</div><div class="sheet-s">${sub}</div><div class="fp">${ic(I.finger, 'i xl')}</div><div class="sheet-s">Touch the fingerprint sensor</div><div class="sheet-a"><span>Use PIN</span><span>Cancel</span></div></div>`;
}

function lockScreen({ desktop, auto, note }) {
  return `<div class="lock"><div class="lock-c">${ic(I.wallet, 'i xxl primary')}<div class="lock-t">Balance Tracker</div><div class="muted">${desktop ? 'Locked. Unlock with this computer\'s fingerprint or PIN.' : 'Locked. Unlock with your fingerprint, face or screen lock.'}</div><span class="btn primary">${ic(I.finger)} Unlock</span>${note ? `<div class="muted sm">${note}</div>` : ''}</div></div>${!desktop && auto ? systemSheet('Unlock Balance Tracker', 'Confirm it is you') : ''}`;
}

function blurLock({ desktop }) {
  return `<div class="blurwrap">${dashboard({ desktop, masked: false, eye: false })}</div><div class="frost"><div class="card pad lock-card">${ic(I.lock, 'i xl primary')}<div class="lock-t">Locked</div><div class="muted sm">Tap Unlock and confirm with your ${desktop ? 'computer\'s' : 'phone\'s'} screen lock.</div><span class="btn primary">${ic(I.finger)} Unlock</span></div></div>`;
}

function settingsCard(variant) {
  const sw = (on) => `<span class="sw ${on ? 'on' : ''}"><span></span></span>`;
  const row = (label, sub, ctl) => `<div class="srow"><div><div class="sm semi">${label}</div>${sub ? `<div class="xs muted">${sub}</div>` : ''}</div>${ctl}</div>`;
  const select = (v) => `<span class="sel-box">${v}${ic(I.chevron, 'i sm muted')}</span>`;
  let rows = '';
  if (variant === 'mask') {
    rows = row('Hide balances when the app opens', 'Every amount shows as ₹ ••••••. The eye button shows them after your screen lock.', sw(true)) + row('Hide again after', null, select('15 minutes'));
  } else if (variant === 'timeout') {
    rows = row('Lock with the phone\'s screen lock', 'Fingerprint, face or PIN, as when you unlock the phone.', sw(true)) +
      row('Lock after the app is away for', 'A refresh in progress is never interrupted.', select('5 minutes')) +
      row('Also lock in desktop browsers', 'Uses Touch ID or Windows Hello where the computer has it.', sw(false));
  } else {
    rows = row('Lock with the phone\'s screen lock', 'Locks every time you leave the app, and on every open. A refresh in progress is never interrupted.', sw(true));
  }
  const title = variant === 'mask' ? 'Balance privacy' : 'App lock';
  return `<div class="hdr"><div class="brand">${ic(I.back, 'i lg')}<span>Settings</span></div></div><div class="pbody"><div class="card pad"><div class="row g2 semi lgt">${ic(I.shield, 'i lg primary')} ${title}</div>${rows}</div>
  <div class="card pad"><div class="row g2 semi lgt">${ic(I.shield, 'i lg primary')} Vault</div><div class="sm muted">Passphrase set. Separate from ${variant === 'mask' ? 'balance privacy' : 'App lock'}: it still asks for the passphrase before a refresh fills a bank login.</div></div></div>`;
}

const frame = (kind, theme, inner, label) =>
  `<figure class="fig"><div class="${kind} ${theme}"><div class="screen">${inner}</div></div><figcaption>${label}</figcaption></figure>`;

function optionBlock(o) {
  const shots = [];
  for (const theme of ['light', 'dark']) shots.push(frame('phone', theme, o.phone(), `Phone · ${theme}`));
  for (const theme of ['light', 'dark']) shots.push(frame('desk', theme, o.desk(), `Desktop · ${theme}`));
  for (const theme of ['light', 'dark']) shots.push(frame('phone', theme, o.settings(), `Settings, phone · ${theme}`));
  shots.push(frame('desk', 'light', o.settings(), 'Settings, desktop · light'));
  return `<section class="opt${o.rec ? ' rec' : ''}"><h2>${o.title}${o.rec ? ' <span class="recb">Recommended</span>' : ''}</h2><p class="lead">${o.lead}</p>
  <div class="shots">${shots.join('')}</div>
  <div class="pc"><div><h3>Pros</h3><ul>${o.pros.map((p) => `<li>${p}</li>`).join('')}</ul></div><div><h3>Cons</h3><ul>${o.cons.map((p) => `<li>${p}</li>`).join('')}</ul></div></div>
  <p class="refresh"><b>During a bank refresh:</b> ${o.refresh}</p></section>`;
}

const options = [
  {
    title: 'Option 1 · Masked amounts with an eye button (PersonalFinance as it is)',
    lead: 'The app opens normally, but every amount reads ₹ ••••••. The eye button asks for the phone\'s screen lock and shows amounts for 15 minutes. Desktop browsers show amounts without asking, as in PersonalFinance.',
    phone: () => dashboard({ desktop: false, masked: true, eye: true }) + systemSheet('Show balances', 'Balance Tracker wants to confirm it is you'),
    desk: () => dashboard({ desktop: true, masked: true, eye: true }),
    settings: () => settingsCard('mask'),
    pros: ['Same behaviour the owner already uses in PersonalFinance.', 'Opening the app to check a date or add a record needs no unlock.', 'Nothing is covered, so a refresh and the bank window are untouched.'],
    cons: ['Names, bank, account endings, FD dates and the trend line\'s shape stay visible.', 'Every place that prints an amount must be masked (dashboard, trend graph and its axis, entry form, edit dialogs, copy button, refresh summary): one missed spot leaks.', 'The bank page in a refresh shows its own balances; it cannot be masked.'],
    refresh: 'nothing changes; the refresh summary\'s amounts are masked like the rest.',
  },
  {
    title: 'Option 2 · Full-screen lock after the app is away for a while',
    rec: true,
    lead: 'On every cold start, and when the app comes back after being away longer than a chosen time (default 5 minutes), an opaque lock screen covers everything and the phone\'s fingerprint/face/PIN prompt opens by itself. The Unlock button stays for a cancelled prompt. The recent-apps thumbnail shows no balances.',
    phone: () => lockScreen({ desktop: false, auto: true }),
    desk: () => lockScreen({ desktop: true, auto: false, note: 'Shown only if "Also lock in desktop browsers" is on (off by default).' }),
    settings: () => settingsCard('timeout'),
    pros: ['Hides everything (names and FDs too) with one component, so nothing can leak through a missed spot.', 'Quick app switches (reading an SMS, a call) do not ask again.', 'The same pattern as banking apps; the setting lets the owner pick "Immediately" for the strictest lock.'],
    cons: ['Needs a small native plugin in the Android app (the PersonalFinance web check does not work inside the app).', 'One prompt per cold start even to glance at a date.'],
    refresh: 'a lock that comes due while a refresh runs waits; it shows once the run ends and the bank window closes, so OTP and captcha prompts are never blocked.',
  },
  {
    title: 'Option 3 · Lock every time, over a blurred dashboard, unlock on tap',
    lead: 'The app locks the moment it goes to the background. Coming back shows the dashboard heavily blurred under a small lock card; the prompt opens only when Unlock is tapped. No timeout setting.',
    phone: () => blurLock({ desktop: false }),
    desk: () => blurLock({ desktop: true }),
    settings: () => settingsCard('every'),
    pros: ['Strictest: no window where the app is open without an unlock.', 'The blurred layout makes it clear which screen will come back.', 'No surprise prompt: it asks only when tapped.'],
    cons: ['An unlock after every SMS check or call; tiring during the day.', 'A blur can still show the size of large totals and the chart\'s shape; the data is also still on screen under it.', 'Extra tap on every return.'],
    refresh: 'the lock still waits for the run to end, because locking at every background trip would otherwise fire during OTP reading.',
  },
];

const css = `
:root{font-family:Arial,Helvetica,sans-serif}
.light{--background:210 29% 96%;--foreground:210 10% 23%;--card:210 29% 96%;--popover:210 29% 100%;--primary:207 82% 69%;--primary-foreground:210 40% 98%;--secondary:210 20% 90%;--muted:210 20% 90%;--muted-foreground:210 10% 45%;--accent:124 42% 64%;--border:210 20% 85%;--input:210 20% 85%;--radius:.5rem;color-scheme:light}
.dark{--background:210 10% 10%;--foreground:0 0% 98%;--card:210 10% 10%;--popover:210 10% 10%;--primary:207 82% 69%;--primary-foreground:210 10% 15%;--secondary:210 10% 20%;--muted:210 10% 20%;--muted-foreground:0 0% 63.9%;--accent:124 42% 64%;--border:210 10% 25%;--input:210 10% 25%;--radius:.5rem;color-scheme:dark}
body{margin:0;background:#eef1f4;color:#2c3338}
.page{max-width:1500px;margin:0 auto;padding:24px}
h1{margin:0 0 6px} .intro{max-width:980px;line-height:1.5}
.opt{background:#fff;border:1px solid #d5dde5;border-radius:12px;padding:20px;margin:24px 0}
.opt.rec{border:3px solid hsl(207 82% 55%)}
.recb{background:hsl(207 82% 69%);color:#fff;font-size:13px;padding:3px 10px;border-radius:999px;vertical-align:middle}
.lead{max-width:1100px;line-height:1.5}
.shots{display:flex;flex-wrap:wrap;gap:18px;align-items:flex-start}
.fig{margin:0}.fig figcaption{font-size:12px;color:#555;text-align:center;margin-top:4px}
.phone,.desk{position:relative;overflow:hidden;border:6px solid #1f2328;border-radius:22px;background:hsl(var(--background));color:hsl(var(--foreground))}
.phone{width:360px;height:720px;zoom:.62}
.desk{width:1100px;height:680px;zoom:.42;border-radius:10px}
.screen{position:absolute;inset:0;overflow:hidden;font-size:14px}
.pc{display:grid;grid-template-columns:1fr 1fr;gap:20px}.pc ul{margin:4px 0;padding-left:20px;line-height:1.5}
.refresh{background:#f3f6f9;border-radius:8px;padding:10px 12px}
.i{width:16px;height:16px;flex:none}.i.sm{width:14px;height:14px;vertical-align:-2px}.i.lg{width:22px;height:22px}.i.xl{width:40px;height:40px}.i.xxl{width:56px;height:56px}
.primary{color:hsl(var(--primary))}.primary-t{color:hsl(var(--primary))}
.muted{color:hsl(var(--muted-foreground))}.sm{font-size:13px}.xs{font-size:12px;line-height:1.4}.lg{font-size:17px}.lgt{font-size:17px}.semi{font-weight:600}.mono{font-family:ui-monospace,monospace}
.row{display:flex;align-items:center}.g2{gap:8px}.g3{gap:12px}.wrap{flex-wrap:wrap}
.hdr{height:64px;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 16px;border-bottom:1px solid hsl(var(--border));background:hsl(var(--background)/.8)}
.brand{display:flex;align-items:center;gap:8px;font-size:19px;font-weight:600}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:40px;padding:0 16px;border-radius:calc(var(--radius) - 2px);font-size:14px;font-weight:500;white-space:nowrap}
.btn.icon{width:40px;padding:0}.btn.outline{border:1px solid hsl(var(--input));background:hsl(var(--background))}.btn.ghost{background:transparent}
.btn.primary{background:hsl(var(--primary));color:hsl(var(--primary-foreground))}
.card{border:1px solid hsl(var(--border));border-radius:var(--radius);background:hsl(var(--card));box-shadow:0 1px 2px rgba(0,0,0,.05)}
.pad{padding:18px;display:flex;flex-direction:column;gap:12px}
.pbody{padding:16px;display:flex;flex-direction:column;gap:16px}
.dgrid{display:grid;grid-template-columns:340px 1fr;gap:24px;padding:24px 32px}
.big{font-size:30px;font-weight:700}.mid{font-size:22px;font-weight:600}
.acct{border-top:1px solid hsl(var(--border));padding-top:12px;display:flex;flex-direction:column;gap:10px}
.acct-h{display:flex;align-items:center;gap:12px}.acct-h .i{margin-left:auto}
.tile{flex:1;min-width:130px;padding:14px;border:1px solid hsl(var(--border));border-radius:var(--radius);background:hsl(var(--background))}
.tile .muted{display:flex;gap:6px;align-items:center;margin-bottom:6px}
.cal{display:grid;grid-template-columns:repeat(7,1fr);gap:6px;text-align:center;font-size:13px}
.cal span{padding:8px 0;border-radius:6px}.cal .has{background:hsl(var(--muted));font-weight:700;color:hsl(124 42% 34%)}.dark .cal .has{color:hsl(var(--accent))}
.cal .sel{background:hsl(var(--primary));color:hsl(var(--primary-foreground))}
.lock{position:absolute;inset:0;background:hsl(var(--background));display:flex;align-items:center;justify-content:center}
.lock-c{display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center;max-width:300px}
.lock-t{font-size:22px;font-weight:600}
.scrim{position:absolute;inset:0;background:rgba(0,0,0,.45)}
.sheet{position:absolute;left:10px;right:10px;bottom:10px;border-radius:24px;padding:22px 20px;background:#f7f2fa;color:#1d1b20;display:flex;flex-direction:column;align-items:center;gap:8px;font-family:Roboto,Arial,sans-serif}
.dark .sheet{background:#2b2930;color:#e6e0e9}
.sheet-t{font-size:20px}.sheet-s{font-size:13px;opacity:.75}.fp{color:#6750a4;margin:10px 0}.dark .fp{color:#d0bcff}
.sheet-a{display:flex;justify-content:space-between;width:100%;margin-top:8px;color:#6750a4;font-weight:600;font-size:14px}.dark .sheet-a{color:#d0bcff}
.blurwrap{position:absolute;inset:0;filter:blur(14px) saturate(.6);transform:scale(1.04)}
.frost{position:absolute;inset:0;background:hsl(var(--background)/.35);display:flex;align-items:center;justify-content:center}
.lock-card{align-items:center;text-align:center;width:260px;background:hsl(var(--popover))}
.srow{display:flex;align-items:center;justify-content:space-between;gap:12px;border-top:1px solid hsl(var(--border));padding-top:12px}
.sw{width:44px;height:24px;border-radius:999px;background:hsl(var(--input));position:relative;flex:none}.sw span{position:absolute;top:2px;left:2px;width:20px;height:20px;border-radius:50%;background:hsl(var(--background));box-shadow:0 1px 2px rgba(0,0,0,.3)}
.sw.on{background:hsl(var(--primary))}.sw.on span{left:22px}
.sel-box{display:inline-flex;align-items:center;gap:6px;height:36px;padding:0 10px;border:1px solid hsl(var(--input));border-radius:calc(var(--radius) - 2px);font-size:13px;white-space:nowrap;background:hsl(var(--background))}
.desk .pbody{max-width:760px;margin:0 auto;padding:32px}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{border:1px solid #d5dde5;padding:6px 8px;text-align:left;vertical-align:top}
`;

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>App lock mockups · Balance Tracker</title><style>${css}</style></head><body><div class="page">
<h1>App lock: three options</h1>
<p class="intro">Each option is drawn with Balance Tracker's own tokens (src/app/globals.css) and its Button, Card, Switch and Badge styles, in light and dark, at phone and desktop widths. The fingerprint sheet is Android's own prompt, drawn by the system. Amounts are made up. <b>Recommendation: Option 2.</b></p>
<table><tr><th></th><th>Option 1: masked amounts</th><th>Option 2: lock after time away (recommended)</th><th>Option 3: lock every time, blurred</th></tr>
<tr><td>What is hidden</td><td>Amounts only</td><td>Everything</td><td>Everything (blurred, data still drawn under it)</td></tr>
<tr><td>When it asks</td><td>When the eye is tapped</td><td>Cold start, and return after N minutes (default 5)</td><td>Every return, when Unlock is tapped</td></tr>
<tr><td>Prompt</td><td>On tap</td><td>Opens by itself; Unlock button as retry</td><td>On tap</td></tr>
<tr><td>Android work</td><td>Native prompt plugin + mask in every amount</td><td>Native prompt plugin + one overlay</td><td>Native prompt plugin + one overlay</td></tr>
<tr><td>Recent-apps thumbnail</td><td>Shows masked screen</td><td>Hidden</td><td>Hidden</td></tr></table>
${options.map(optionBlock).join('')}
</div></body></html>`;

writeFileSync(new URL('../app-lock-mockups.html', import.meta.url), html);
console.log('bytes', Buffer.byteLength(html));
