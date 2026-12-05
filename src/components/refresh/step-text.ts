import type { TFunction } from 'i18next';
import type { AccountKind, LoginTarget, StepKind } from '@/lib/refresh';

/** "Login", "Savings ••••1234 balance" or "••••1234 FDs". */
export function stepText(t: TFunction, kind: StepKind, accountKind: AccountKind | null, last4: string | null): string {
  if (kind === 'login') return t('refresh.step.login');
  const k = accountKind ? t(`refresh.step.${accountKind}`) : '';
  if (kind === 'balance') return t('refresh.step.balance', { kind: k, last4: last4 ?? '????' }).trim();
  if (kind === 'fds') return t('refresh.step.fds', { last4: last4 ?? '????' });
  // A step kind this build does not know (a newer engine): say what it is about, never mislabel it.
  return t('refresh.step.other', { last4: last4 ?? '????' });
}

/** Names a stored step (which has only ids) from the current Settings. */
export function describeStoredStep(
  t: TFunction,
  step: { bankLoginId: string; accountId: string | null; kind: StepKind },
  logins: readonly LoginTarget[],
): { label: string; step: string } {
  const login = logins.find((l) => l.id === step.bankLoginId);
  const account = step.accountId ? login?.accounts.find((a) => a.id === step.accountId) : undefined;
  return {
    label: login?.label ?? '',
    step: stepText(t, step.kind, account?.kind ?? null, account?.last4 ?? null),
  };
}
