/**
 * The PNB attempt-lock work (branch pnb-block-retry) keeps a refused-password
 * record, `loginAttempts`, in each login's policy. bank_logins has no column
 * for it, so the policy store keeps that part on the device and must return it
 * with the cap from the database, never drop it, and fail closed:
 * - unreadable device storage reads every login's record as "tries used up";
 * - a record the device did not keep is a failed save, never a silent loss;
 * - the record never reaches the database, and writing it changes no cap.
 */
import { COOL_OFF_MS, FakeClock, capAfterSecurityPrompt, raiseLoginModeCap, type LoginPolicy } from '@/lib/refresh';
import { DbPolicyStore } from '../db-policy-store';
import { LocalPolicyStore, POLICY_STORAGE_KEY, type KeyValueStorage } from '../local-policy-store';
import { fakeSupabase } from '../testing/fake-supabase';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const STEP = 'cccccccc-0000-4000-8000-00000000000c';

interface Attempts {
  refusedSubmits: number;
  stepIds: string[];
  settledStepId: string | null;
  refusedWith: 'login_rejected' | 'captcha_wrong' | 'locked' | null;
}
type WithAttempts = LoginPolicy & { loginAttempts?: Attempts };
const CLOSED: Attempts = { refusedSubmits: 1000, stepIds: [], settledStepId: null, refusedWith: null };
const rec = (over: Partial<Attempts> = {}): Attempts => ({ refusedSubmits: 1, stepIds: [STEP], settledStepId: null, refusedWith: null, ...over });
const base = (id: string): LoginPolicy => ({ bankLoginId: id, modeCap: null, raiseBlockedUntil: null, lastSecurityPromptAt: null });
const withAttempts = (p: LoginPolicy, a: Attempts) => ({ ...p, loginAttempts: a }) as LoginPolicy;

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => void (data[k] = v) };
}

function setup(storage: KeyValueStorage = memoryStorage()) {
  const clock = new FakeClock();
  const sb = fakeSupabase(() => clock.now());
  sb.tables.bank_logins.push({ id: A, bank: 'PNB', login_mode: 'auto' }, { id: B, bank: 'PNB', login_mode: 'auto' });
  const make = (s: KeyValueStorage = storage) => new DbPolicyStore(sb.client, new LocalPolicyStore(s, clock), clock);
  const row = (id: string) => sb.tables.bank_logins.find((r) => r.id === id)!;
  return { clock, sb, store: make(), make, row, storage };
}
const read = async (s: { getLoginPolicy(id: string): Promise<LoginPolicy | null> }, id: string) =>
  ((await s.getLoginPolicy(id)) as WithAttempts | null)?.loginAttempts;

describe('DbPolicyStore keeps loginAttempts on the device', () => {
  it('returns the record it was given, on this instance and a fresh one over the same device', async () => {
    const { store, make, sb } = setup();
    await store.setLoginPolicy(withAttempts(base(A), rec()));
    expect(await read(store, A)).toEqual(rec());
    expect(await read(make(), A)).toEqual(rec());
    expect(await read(make(), B)).toBeUndefined();
    // Nothing about it reaches the database, and an unchanged cap is not written.
    expect(JSON.stringify(sb.writes)).not.toMatch(/refused|loginAttempts|stepIds/);
    expect(sb.writes.filter((w) => w.table === 'bank_logins')).toEqual([]);
  });

  it('keeps the record when a cap is written, held, flushed and raised', async () => {
    const { clock, store, make, row } = setup();
    await store.setLoginPolicy(withAttempts(base(A), rec()));
    const cap = capAfterSecurityPrompt(A, clock.now());
    await store.setLoginPolicy(withAttempts(cap, rec({ refusedSubmits: 2 })));
    expect(row(A).login_mode_cap).toBe('user_types');
    const view = (await make().getLoginPolicy(A)) as WithAttempts;
    expect(view).toEqual({ ...cap, loginAttempts: rec({ refusedSubmits: 2 }) });
    // A cap written by a policy without the field keeps the record.
    await store.setLoginPolicy(capAfterSecurityPrompt(A, clock.now()));
    expect(await read(store, A)).toEqual(rec({ refusedSubmits: 2 }));
    // The Settings raise spreads the view (record included) and still lifts the cap.
    clock.advance(COOL_OFF_MS + 1);
    expect(await raiseLoginModeCap(store, A, clock.now())).toEqual({ ok: true });
    expect(row(A).login_mode_cap).toBeNull();
    expect(await read(make(), A)).toEqual(rec({ refusedSubmits: 2 }));
  });

  it('writes no cap when only the record changed, even after a read that the database failed', async () => {
    const { sb, store, row } = setup();
    sb.failNext('bank_logins', 1);
    const view = (await store.getLoginPolicy(A))!;
    expect(view.modeCap).toBe('user_types'); // closed while the database cannot be read
    await store.setLoginPolicy(withAttempts(view, rec()));
    expect(row(A).login_mode_cap).toBeUndefined();
    expect(sb.writes.filter((w) => w.table === 'bank_logins')).toEqual([]);
    expect(await read(store, A)).toEqual(rec());
  });

  it('reports a cap the database did not take, even when the retry also carries the record (review R7-F1)', async () => {
    const { clock, sb, store, row } = setup();
    await store.getLoginPolicy(A);
    const cap = withAttempts(capAfterSecurityPrompt(A, clock.now()), rec());
    sb.refuseUpdates('bank_logins', { code: '08006', message: 'connection lost' });
    await expect(store.setLoginPolicy(cap)).rejects.toMatchObject({ code: '08006' });
    // The engine retries the same write; the cache now holds the cap unconfirmed. Still reported.
    await expect(store.setLoginPolicy(cap)).rejects.toMatchObject({ code: '08006' });
    expect(row(A).login_mode_cap).toBeUndefined();
    sb.allowUpdates('bank_logins');
    await store.setLoginPolicy(cap); // the database is back: the cap lands
    expect(row(A).login_mode_cap).toBe('user_types');
    // The database holds it now: a later record write issues no cap update (review R8-F3).
    const updates = () => sb.writes.filter((w) => w.table === 'bank_logins' && w.op === 'update').length;
    const before = updates();
    await store.setLoginPolicy(withAttempts((await store.getLoginPolicy(A))!, rec({ refusedSubmits: 2 })));
    expect(updates()).toBe(before);
    expect(await read(store, A)).toEqual(rec({ refusedSubmits: 2 }));
  });

  it('never writes an older closed view spread back after another read (review R7-F2)', async () => {
    const { clock, sb, store, row } = setup();
    sb.failNext('bank_logins', 1);
    const older = (await store.getLoginPolicy(A))!;
    clock.advance(60_000);
    sb.failNext('bank_logins', 1);
    await store.getLoginPolicy(A); // a later closed view replaces the last one
    await store.setLoginPolicy(withAttempts(older, rec()));
    await store.getLoginPolicy(A);
    expect(row(A).login_mode_cap).toBeUndefined();
    expect(sb.writes.filter((w) => w.table === 'bank_logins')).toEqual([]);
    expect(await read(store, A)).toEqual(rec());
  });

  it('never writes a closed view spread back after a later read succeeded (review R8-F1)', async () => {
    const { sb, store, row } = setup();
    sb.failNext('bank_logins', 1);
    const closed = (await store.getLoginPolicy(A))!;
    expect(closed.modeCap).toBe('user_types');
    expect(await store.getLoginPolicy(A)).toBeNull(); // another reader: the database answers
    await store.setLoginPolicy(withAttempts(closed, rec()));
    expect(row(A).login_mode_cap).toBeUndefined();
    expect(sb.writes.filter((w) => w.table === 'bank_logins')).toEqual([]);
  });

  it('treats a record whose step ids are reordered as a change to store', async () => {
    const { store, make } = setup();
    const two = rec({ stepIds: [STEP, 'dddddddd-0000-4000-8000-00000000000d'] });
    await store.setLoginPolicy(withAttempts(base(A), two));
    const swapped = { ...two, stepIds: [...two.stepIds].reverse() };
    await store.setLoginPolicy(withAttempts(base(A), swapped));
    expect(await read(make(), A)).toEqual(swapped);
  });

  it('reads every login as tries used up when device storage is unreadable, and one write does not loosen the others', async () => {
    const storage = memoryStorage({ [POLICY_STORAGE_KEY]: '{not json' });
    const { store, make } = setup(storage);
    expect(await read(store, A)).toEqual(CLOSED);
    expect(await read(store, B)).toEqual(CLOSED);
    // The engine writes the record over the view it read (here the closed one): no cap changes.
    const view = (await store.getLoginPolicy(A))!;
    await store.setLoginPolicy(withAttempts(view, rec({ refusedSubmits: 0, stepIds: [] })));
    expect(await read(make(), A)).toEqual(rec({ refusedSubmits: 0, stepIds: [] }));
    expect(await read(make(), B)).toEqual(CLOSED);
    // A write that would also lift the closed cap is refused for the cap; the record it carried is kept.
    await expect(store.setLoginPolicy(withAttempts(base(B), rec()))).rejects.toThrow(/cool-off/);
    expect(await read(make(), B)).toEqual(rec());
  });

  it('fails the save, and still reads closed, when the device does not keep the record', async () => {
    const lost: KeyValueStorage = { getItem: () => '{not json', setItem: () => undefined };
    const { store } = setup(lost);
    const view = (await store.getLoginPolicy(A))!;
    await expect(store.setLoginPolicy(withAttempts(view, rec({ refusedSubmits: 0, stepIds: [] })))).rejects.toThrow(/did not keep/);
    expect(await read(store, A)).toEqual(CLOSED);
    const none = new DbPolicyStore(setup().sb.client, new LocalPolicyStore(null, new FakeClock()), new FakeClock());
    const noneView = (await none.getLoginPolicy(A))!;
    await expect(none.setLoginPolicy(withAttempts(noneView, rec()))).rejects.toThrow(/unavailable/);
    expect(await read(none, A)).toEqual(CLOSED);
  });

  it('on a device that cannot keep records, still writes a cap to the database (review R6-F1)', async () => {
    const { clock, sb, row } = setup();
    const none = new DbPolicyStore(sb.client, new LocalPolicyStore(null, clock), clock);
    const view = (await none.getLoginPolicy(A)) as WithAttempts;
    expect(view.loginAttempts).toEqual(CLOSED);
    // The security prompt spreads the closed record it read: writing it back is a no-op, the cap goes through.
    await none.setLoginPolicy(withAttempts(capAfterSecurityPrompt(A, clock.now()), view.loginAttempts!));
    expect(row(A).login_mode_cap).toBe('user_types');
    // A new record that cannot be kept fails the call, after the cap reached the database.
    await expect(none.setLoginPolicy(withAttempts(capAfterSecurityPrompt(B, clock.now()), rec()))).rejects.toThrow(/unavailable/);
    expect(row(B).login_mode_cap).toBe('user_types');
    expect(await read(none, B)).toEqual(CLOSED);
  });

  it('standalone device store: a record it cannot keep fails the call and reads closed; the caps are still kept', async () => {
    const clock = new FakeClock();
    const lost: KeyValueStorage = { getItem: () => '{not json', setItem: () => undefined };
    const local = new LocalPolicyStore(lost, clock);
    const cap = capAfterSecurityPrompt(A, clock.now());
    await expect(local.setLoginPolicy(withAttempts(cap, rec()))).rejects.toThrow(/did not keep/);
    expect(((await local.getLoginPolicy(A)) as WithAttempts).loginAttempts).toEqual(CLOSED);
    expect((await local.getLoginPolicy(A))?.modeCap).toBe('user_types');
  });

  it('reads a stored record that does not validate as closed for every login', async () => {
    const storage = memoryStorage();
    const { store, make } = setup(storage);
    await store.setLoginPolicy(withAttempts(base(A), rec()));
    const blob = JSON.parse(storage.data[POLICY_STORAGE_KEY]);
    blob.attempts[A].refusedSubmits = -5;
    storage.data[POLICY_STORAGE_KEY] = JSON.stringify(blob);
    expect(await read(make(), A)).toEqual(CLOSED);
    expect(await read(make(), B)).toEqual(CLOSED);
  });

  it('refuses a malformed record before writing anything', async () => {
    const storage = memoryStorage();
    const { store } = setup(storage);
    const bad = { ...rec(), refusedSubmits: 1.5 } as Attempts;
    await expect(store.setLoginPolicy(withAttempts(base(A), bad))).rejects.toThrow(/not a valid record/);
    await expect(store.setLoginPolicy(withAttempts(base(A), { ...rec(), password: 'x' } as unknown as Attempts))).rejects.toThrow(/not a valid record/);
    expect(storage.data[POLICY_STORAGE_KEY]).toBeUndefined();
  });
});
