import { getCSRFToken, type AuthPrincipal } from '../auth';

export interface TOTPChallenge {
  challenge: string;
  expiresAt: string;
}

export interface TOTPEnrollment extends TOTPChallenge {
  secret: string;
  qrPng: string;
}

export interface TOTPChange {
  principal: AuthPrincipal;
  recoveryCodes?: string[];
}

export class TOTPRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }

  get restartRequired() {
    return this.status === 410 || this.status === 429;
  }
}

export async function postTOTP<T>(path: string, body: object): Promise<T> {
  const endpoint = '/api/v1/auth/' + path;
  const headers = new Headers({ 'Content-Type': 'application/json' });
  const csrf = getCSRFToken();
  if (csrf) headers.set('X-CSRF-Token', csrf);
  const response = await fetch(endpoint, {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    headers,
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new TOTPRequestError(response.status, `POST ${endpoint} · HTTP ${response.status}\n${await response.text()}`);
  }
  return response.json() as Promise<T>;
}
