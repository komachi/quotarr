export function nowIso(): string {
  return new Date().toISOString();
}

export function readJson<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return JSON.parse(value) as T;
  return value as T;
}

export function writeJson(value: unknown): string {
  return JSON.stringify(value ?? null);
}
