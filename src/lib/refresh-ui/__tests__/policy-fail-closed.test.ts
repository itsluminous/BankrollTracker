/**
 * Review R2-F3: an unreadable policy blob on the device failed closed only
 * until the next cap was written; that write replaced the blob with one entry,
 * so every other login then read as uncapped. The device cache must fail
 * closed for every login it cannot vouch for.
 */
import { FakeClock, COOL_OFF_MS } from '@/lib/refresh';
import { LocalPolicyStore, POLICY_STORAGE_KEY, type KeyValueStorage } from '../local-policy-store';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => void (data[k] = v) };
}

const capA = (now: number) => ({ bankLoginId: A, modeCap: 'user_types' as const, raiseBlockedUntil: now + COOL_OFF_MS, lastSecurityPromptAt: now });

describe('device policy cache fails closed for every login', () => {
  it.each([
    ['not JSON', '{oops'],
    ['an array', '[]'],
    ['an entry that does not validate', JSON.stringify({ [A]: { bankLoginId: A, modeCap: 'auto', raiseBlockedUntil: 'x', lastSecurityPromptAt: null } })],
  ])('keeps login B capped after a cap for login A is written over a blob that is %s', async (_name, raw) => {
    const clock = new FakeClock();
    const storage = memoryStorage({ [POLICY_STORAGE_KEY]: raw });
    await new LocalPolicyStore(storage, clock).setLoginPolicy(capA(clock.now()));

    const later = new LocalPolicyStore(storage, clock);
    expect(await later.getLoginPolicy(A)).toMatchObject({ modeCap: 'user_types' });
    const b = await later.getLoginPolicy(B);
    expect(b).toMatchObject({ bankLoginId: B, modeCap: 'user_types' });
    expect(b!.raiseBlockedUntil).toBeGreaterThanOrEqual(clock.now() + COOL_OFF_MS);
  });

  it('dates the closed cool-off from when the bad blob was found, not from every read', async () => {
    const clock = new FakeClock();
    const storage = memoryStorage({ [POLICY_STORAGE_KEY]: '{oops' });
    const first = await new LocalPolicyStore(storage, clock).getLoginPolicy(B);
    clock.advance(60_000);
    const again = await new LocalPolicyStore(storage, clock).getLoginPolicy(B);
    expect(again!.raiseBlockedUntil).toBe(first!.raiseBlockedUntil);
  });
});
