export class AppError extends Error {
  statusCode: number;
  code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class ProviderError extends AppError {
  raw?: unknown;

  constructor(statusCode: number, message: string, raw?: unknown) {
    super(statusCode, message);
    this.name = 'ProviderError';
    this.raw = raw;
  }
}
