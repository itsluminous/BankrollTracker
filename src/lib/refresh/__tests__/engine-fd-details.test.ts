/**
 * Engine: FDs whose maturity date is only on a detail page per FD (PNB), and
 * FDs that name no linked account. The bank is a synthetic one defined here;
 * nothing contacts a real site.
 */
import type { BankAdapter, ParsedPage } from '../adapter';
import type { FakeClock } from '../clock';
import type { Classification, LoginTarget } from '../types';
import { adapterRig } from '../testing/adapter-rig';
import { FakeHost, fixedSecrets, type Transition } from '../testing/fake-host';
import { blockNetwork } from '../testing/network-guard';
import { stepCodes } from '../testing/rig';
import { SENTINEL } from '../testing/scenario';

blockNetwork();

const B = 'https://detail.example';
const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
const num = (s: string | null | undefined) => {
  const c = (s ?? '').replace(/[^0-9.]/g, '');
  return /\d/.test(c) ? Number(c) : NaN;
};

const detailAdapter: BankAdapter = {
  bank: 'DETAIL',
  displayName: 'Detail Bank',
  origins: [B],
  loginUrl: `${B}/login`,
  layouts: ['desktop'],
  views: ['login', 'home', 'accounts', 'fd_detail', 'security_prompt', 'unknown'],
  maxLoginMode: 'auto',
  blockers: [],
  classify(p: ParsedPage): Classification {
    const d = p.doc;
    const view = d.querySelector('#login-form')
      ? 'login'
      : d.querySelector('#fd-detail')
        ? 'fd_detail'
        : d.querySelector('table#sum')
          ? 'accounts'
          : d.querySelector('nav#main')
            ? 'home'
            : 'unknown';
    return { view, layout: 'desktop' };
  },
  urlState: (url) => (new URL(url).pathname.startsWith('/app/') ? 'post_login' : 'pre_login'),
  next(goal, _p, c) {
    if (c.view === 'login') return { type: 'needs_user', kind: 'login' };
    if (c.view === 'unknown') return { type: 'blocked', reason: 'unknown_page' };
    if (goal.kind === 'login') return { type: 'ready' };
    if (c.view === 'accounts') return { type: 'ready' };
    if (c.view === 'fd_detail') return { type: 'click', selector: '#back', label: 'Back' };
    return { type: 'click', selector: 'a#summary', label: 'Summary' };
  },
  recoverUrl: () => `${B}/app/home`,
  loginForm: () => ({ username: '#user', password: '#pass', submit: '#go' }),
  otpForm: () => null,
  captchaForm: () => null,
  extractAccounts: (p) =>
    Array.from(p.doc.querySelectorAll('tr.acct')).map((r) => ({
      last4: r.getAttribute('data-no') ?? '',
      kind: r.getAttribute('data-kind') === 'current' ? 'current' : 'savings',
      balance: num(r.querySelector('.bal')?.textContent),
    })),
  extractFds: () => [],
  fdsUnlinked: true,
  fdDetails: {
    list: (p) =>
      Array.from(p.doc.querySelectorAll('tr.fd')).map((r) => ({
        ref: r.getAttribute('data-ref') ?? '',
        principal: num(r.querySelector('.amt')?.textContent),
        ...(r.getAttribute('data-no') ? { last4: r.getAttribute('data-no') as string } : {}),
      })),
    open: (p, ref) => (/^\d+$/.test(ref) && p.doc.querySelector(`#fd-${ref}`) ? { type: 'click', selector: `#fd-${ref}`, label: 'Open deposit' } : null),
    read: (p) => {
      const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((p.doc.querySelector('#mat')?.textContent ?? '').trim());
      const no = p.doc.querySelector('#no')?.textContent ?? '';
      return { maturityDate: m ? `${m[3]}-${m[2]}-${m[1]}` : '', principal: num(p.doc.querySelector('#amt')?.textContent), ...(no ? { last4: no } : {}) };
    },
  },
};

interface Opts {
  fds?: Array<{ amt: string; mat: string; no?: string }>;
  /** The detail page loads by XHR: the click keeps the page this long, then it changes. */
  detailAfterMs?: number;
  /** The home page's Summary link does nothing. */
  deadSummaryLink?: boolean;
  /** Replace one detail page's HTML. */
  detail?: Record<number, string>;
  /** After the first Back, the summary lists the FDs in reverse order. */
  reorderAfterBack?: boolean;
}

const DEFAULT_FDS: Array<{ amt: string; mat: string; no?: string }> = [
  { amt: '50,000.00', mat: '15/03/2027' },
  { amt: '1,00,000.00', mat: '01/12/2027' },
];

/** Row keys are positions, as PNB's ACCOUNT_NAME_ARRAY[i] ids are, so a reorder changes what a key points at. */
function summaryHtml(fds: Array<{ amt: string; mat: string; no?: string }>, order: number[]) {
  const rows = order
    .map((i, pos) => `<tr class="fd" data-ref="${pos}"${fds[i].no ? ` data-no="${fds[i].no}"` : ''}><td class="amt">${fds[i].amt}</td><td><a id="fd-${pos}">open</a></td></tr>`)
    .join('');
  return page(
    '<table id="sum">' +
      '<tr class="acct" data-no="1111" data-kind="savings"><td class="bal">1,000.50</td></tr>' +
      '<tr class="acct" data-no="2222" data-kind="current"><td class="bal">2,000.25</td></tr>' +
      `${rows}</table>`,
  );
}

function detailHost(clock: FakeClock, o: Opts = {}): FakeHost {
  const fds = o.fds ?? DEFAULT_FDS;
  const order = fds.map((_, i) => i);
  const after = o.reorderAfterBack ? [...order].reverse() : order;
  const pages: Record<string, { html: string }> = {
    [`${B}/login`]: { html: page('<form id="login-form"><input id="user"><input id="pass"><button id="go">Go</button></form>') },
    [`${B}/app/home`]: { html: page('<nav id="main"><a id="summary">Summary</a></nav>') },
    [`${B}/app/summary`]: { html: summaryHtml(fds, order) },
    [`${B}/app/summary?b=1`]: { html: summaryHtml(fds, after) },
  };
  const clicks: Record<string, Record<string, Transition>> = {
    [`${B}/login`]: { '#go': { goto: `${B}/app/home` } },
    [`${B}/app/home`]: o.deadSummaryLink ? {} : { 'a#summary': { goto: `${B}/app/summary` } },
  };
  fds.forEach((fd, i) => {
    pages[`${B}/app/fd/${i}`] = {
      html:
        o.detail?.[i] ??
        page(`<div id="fd-detail">${fd.no ? `<span id="no">${fd.no}</span>` : ''}<span id="amt">${fd.amt}</span><span id="mat">${fd.mat}</span><a id="back">Back</a></div>`),
    };
    clicks[`${B}/app/fd/${i}`] = { '#back': { goto: `${B}/app/summary?b=1` } };
  });
  for (const [s, ord] of [['/app/summary', order], ['/app/summary?b=1', after]] as const) {
    ord.forEach((fdIndex, pos) => ((clicks[`${B}${s}`] ??= {})[`#fd-${pos}`] = { goto: `${B}/app/fd/${fdIndex}`, afterMs: o.detailAfterMs }));
  }
  return new FakeHost({ clock, pages, clicks, secrets: fixedSecrets({ 'd-1': { username: SENTINEL.username, password: SENTINEL.password } }) });
}

const login = (bothHaveFds = false): LoginTarget => ({
  id: 'd-1',
  bank: 'DETAIL',
  label: 'Detail',
  loginMode: 'auto',
  accounts: [
    { id: 'acc-1111', kind: 'savings', last4: '1111', hasFds: true },
    { id: 'acc-2222', kind: 'current', last4: '2222', hasFds: bothHaveFds },
  ],
});

const run = (o: Opts = {}, adapter: BankAdapter = detailAdapter, logins = [login()]) =>
  adapterRig({ adapter, host: (c) => detailHost(c, o), logins });

describe('RefreshEngine: one detail page per FD', () => {
  it('opens each FD in turn, reads its maturity date, goes back between them, and saves ISO dates', async () => {
    const r = run();
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1111=done', 'fds:1111=done', 'balance:2222=done']);
    expect(r.host.clicks()).toEqual(['#go', 'a#summary', '#fd-0', '#back', '#fd-1', '#back']);
    expect(r.sink.saves).toEqual([
      {
        runId: summary.runId,
        bankLoginId: 'd-1',
        accountId: 'acc-1111',
        balance: 1000.5,
        fds: [
          { principal: 50000, maturityDate: '2027-03-15' },
          { principal: 100000, maturityDate: '2027-12-01' },
        ],
      },
      { runId: summary.runId, bankLoginId: 'd-1', accountId: 'acc-2222', balance: 2000.25, fds: undefined },
    ]);
  });

  it('an account with no FD rows saves an empty FD list without opening anything', async () => {
    const r = run({ fds: [] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1111=done', 'fds:1111=done', 'balance:2222=done']);
    expect(r.sink.saves[0]).toMatchObject({ accountId: 'acc-1111', fds: [] });
    expect(r.host.clicks()).toEqual(['#go', 'a#summary']);
  });

  it('a page that is not an FD detail page after the click is layout_changed, and the balance is still saved', async () => {
    const r = run({ detail: { 1: page('<p>Something else</p>') } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1111=done', 'fds:1111=failed(layout_changed)', 'balance:2222=done']);
    expect(r.sink.saves[0]).toEqual(expect.objectContaining({ accountId: 'acc-1111', balance: 1000.5, fds: undefined }));
  });

  it('a detail page without a readable maturity date is layout_changed', async () => {
    const r = run({ detail: { 0: page('<div id="fd-detail"><span id="amt">50,000.00</span><a id="back">Back</a></div>') } });
    const summary = await r.run();
    expect(summary.steps[2]).toMatchObject({ kind: 'fds', status: 'failed', errorCode: 'layout_changed' });
  });

  it('a detail page whose amount differs from the summary row (wrong row opened) is layout_changed', async () => {
    const r = run({ detail: { 0: page('<div id="fd-detail"><span id="amt">99,999.00</span><span id="mat">15/03/2027</span><a id="back">Back</a></div>') } });
    const summary = await r.run();
    expect(summary.steps[2]).toMatchObject({ status: 'failed', errorCode: 'layout_changed' });
  });

  it('a summary whose rows moved between visits is layout_changed', async () => {
    const r = run({ reorderAfterBack: true, fds: [{ amt: '50,000.00', mat: '15/03/2027' }, { amt: '70,000.00', mat: '01/12/2027' }] });
    const summary = await r.run();
    expect(summary.steps[2]).toMatchObject({ status: 'failed', errorCode: 'layout_changed' });
  });

  it('more FD rows than the cap is layout_changed, before any detail page is opened', async () => {
    const many = Array.from({ length: 51 }, () => ({ amt: '1,000.00', mat: '01/01/2030' }));
    const r = run({ fds: many });
    const summary = await r.run();
    expect(summary.steps[2]).toMatchObject({ status: 'failed', errorCode: 'layout_changed' });
    expect(r.host.clicks().some((s) => s.startsWith('#fd-'))).toBe(false);
  });

  it('a detail click that lands on the login page is session_lost', async () => {
    const r = run({ detail: { 0: page('<form id="login-form"><input id="user"><input id="pass"><button id="go">Go</button></form>') } });
    const summary = await r.run();
    expect(summary.steps[2]).toMatchObject({ status: 'failed', errorCode: 'session_lost' });
  });

  it('an adapter without fdDetails keeps the one-page FD read', async () => {
    const onePage: BankAdapter = { ...detailAdapter, fdDetails: undefined, extractFds: () => [{ principal: 7000, maturityDate: '2030-01-01' }] };
    const r = run({}, onePage);
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1111=done', 'fds:1111=done', 'balance:2222=done']);
    expect(r.sink.saves[0].fds).toEqual([{ principal: 7000, maturityDate: '2030-01-01' }]);
    expect(r.host.clicks().some((s) => s.startsWith('#fd-'))).toBe(false);
  });
});

describe('RefreshEngine: FDs that name no linked account', () => {
  it('fails each FD step as fd_owner_ambiguous when two accounts of the login are marked as having FDs, and still saves balances', async () => {
    const r = run({}, detailAdapter, [login(true)]);
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1111=done',
      'fds:1111=failed(fd_owner_ambiguous)',
      'balance:2222=done',
      'fds:2222=failed(fd_owner_ambiguous)',
    ]);
    expect(r.host.clicks().some((s) => s.startsWith('#fd-'))).toBe(false);
    expect(r.sink.saves.map((s) => [s.accountId, s.balance, s.fds])).toEqual([
      ['acc-1111', 1000.5, undefined],
      ['acc-2222', 2000.25, undefined],
    ]);
    expect(summary.status).toBe('partial');
  });

  it('an adapter whose FDs name their account is not affected by two marked accounts', async () => {
    const linked: BankAdapter = { ...detailAdapter, fdsUnlinked: false, fdDetails: undefined };
    const r = run({}, linked, [login(true)]);
    const summary = await r.run();
    expect(summary.steps.filter((s) => s.kind === 'fds').map((s) => s.status)).toEqual(['done', 'done']);
  });
});

describe('RefreshEngine: review round 1 (code-review.md)', () => {
  it('R4: two equal-amount FDs that swap places between visits are caught by their deposit numbers', async () => {
    const r = run({
      reorderAfterBack: true,
      fds: [
        { amt: '50,000.00', mat: '15/03/2027', no: '9001' },
        { amt: '50,000.00', mat: '01/12/2027', no: '9002' },
      ],
    });
    const summary = await r.run();
    expect(summary.steps[2]).toMatchObject({ kind: 'fds', status: 'failed', errorCode: 'layout_changed' });
  });

  it('R4: a detail page showing another deposit number than the row is layout_changed', async () => {
    const r = run({
      fds: [{ amt: '50,000.00', mat: '15/03/2027', no: '9001' }],
      // Same amount as the row, so only the deposit number can fail it.
      detail: { 0: page('<div id="fd-detail"><span id="no">9999</span><span id="amt">50,000.00</span><span id="mat">15/03/2027</span><a id="back">Back</a></div>') },
    });
    const summary = await r.run();
    expect(summary.steps[2]).toMatchObject({ status: 'failed', errorCode: 'layout_changed' });
  });

  it('R4: matching deposit numbers read normally', async () => {
    const r = run({
      fds: [
        { amt: '50,000.00', mat: '15/03/2027', no: '9001' },
        { amt: '50,000.00', mat: '01/12/2027', no: '9002' },
      ],
    });
    const summary = await r.run();
    expect(summary.steps[2]).toMatchObject({ status: 'done' });
    expect(r.sink.saves[0].fds).toEqual([
      { principal: 50000, maturityDate: '2027-03-15' },
      { principal: 50000, maturityDate: '2027-12-01' },
    ]);
  });

  it('R4: two rows with one key are layout_changed before anything is opened', async () => {
    const dup: BankAdapter = {
      ...detailAdapter,
      fdDetails: { ...detailAdapter.fdDetails!, list: (p, a) => detailAdapter.fdDetails!.list(p, a).map((x) => ({ ...x, ref: '0' })) },
    };
    const r = run({}, dup);
    const summary = await r.run();
    expect(summary.steps[2]).toMatchObject({ status: 'failed', errorCode: 'layout_changed' });
    expect(r.host.clicks().some((s) => s.startsWith('#fd-'))).toBe(false);
  });

  it('a detail page that loads by XHR is given the response time before it is judged', async () => {
    const r = run({ detailAfterMs: 4000 });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1111=done', 'fds:1111=done', 'balance:2222=done']);
    expect(r.sink.saves[0].fds).toHaveLength(2);
  });

  it('R7: a click that changes nothing is not repeated: one click per step, then layout_changed', async () => {
    const r = run({ deadSummaryLink: true });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1111=failed(layout_changed)',
      'fds:1111=failed(layout_changed)',
      'balance:2222=failed(layout_changed)',
    ]);
    expect(r.host.clicks().filter((s) => s === 'a#summary')).toHaveLength(3);
  });
});

describe('RefreshEngine: review round 2 (code-review.md)', () => {
  it('S1: a detail page the adapter is blocked on (a dialog) fails the step before anything is read from it', async () => {
    const wary: BankAdapter = {
      ...detailAdapter,
      next: (g, p, c) => (c.view === 'fd_detail' && p.doc.querySelector('#dlg') ? { type: 'blocked', reason: 'unknown_page' } : detailAdapter.next(g, p, c)),
    };
    let reads = 0;
    const counting: BankAdapter = { ...wary, fdDetails: { ...wary.fdDetails!, read: (p) => (reads++, wary.fdDetails!.read(p)) } };
    const r = run(
      {
        fds: [{ amt: '50,000.00', mat: '15/03/2027' }],
        detail: { 0: page('<div id="fd-detail"><div id="dlg"></div><span id="amt">50,000.00</span><span id="mat">15/03/2027</span><a id="back">Back</a></div>') },
      },
      counting,
    );
    const summary = await r.run();
    expect(summary.steps[2]).toMatchObject({ status: 'failed', errorCode: 'layout_changed' });
    expect(reads).toBe(0);
    expect(r.sink.saves[0].fds).toBeUndefined();
  });
});
