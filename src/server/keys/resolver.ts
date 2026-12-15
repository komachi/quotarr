import { AppError } from '../errors.js';
import { decryptSecret } from './crypto.js';

export interface ApiKeyRow {
  id: string;
  encrypted_value: string | null;
  credential_kind?: string;
  expires_at?: string | null;
  updated_at?: string;
}

export function resolveApiKey(
  key: ApiKeyRow,
  _env: NodeJS.ProcessEnv,
  encryptionKey: Buffer,
): string {
  if (!key.encrypted_value) {
    throw new AppError(500, 'Credential has no stored value');
  }
  try {
    return decryptSecret(key.encrypted_value, encryptionKey);
  } catch {
    throw new AppError(500, 'Failed to decrypt stored credential (wrong ENCRYPTION_KEY?)');
  }
}
