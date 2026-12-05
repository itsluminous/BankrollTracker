/**
 * Public entry point for the vault unlock, for the refresh dialog and any
 * other caller:
 *
 *   const { requestUnlock } = useVault();
 *   const vault = await requestUnlock(); // shows unlock or setup when needed
 *   const password = await vault.decryptField(login.id, 'password', { ct, iv });
 *
 * requestUnlock rejects with SettingsError('cancelled') when the dialog is
 * closed. Keep decrypted values in local variables only, for as short a time
 * as possible; never store, log or send them.
 */
export { useVault, useDataClient, VaultProvider } from '@/components/vault/vault-provider';
export type { DeviceUnlock, VaultContextValue, VaultStatus } from '@/components/vault/vault-provider';
export { SettingsError, type SettingsErrorCode } from '@/lib/settings/errors';
