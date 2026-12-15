import bcrypt from 'bcrypt';

const ROUNDS = 10;

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, ROUNDS);
}

export function isBcryptHash(value: string): boolean {
  return /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(value);
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  try {
    return await bcrypt.compare(password, encoded);
  } catch {
    return false;
  }
}
