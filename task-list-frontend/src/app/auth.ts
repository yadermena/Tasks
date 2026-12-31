export const AUTH_EXPIRED_EVENT = 'task-list-auth-expired';

const AUTH_TOKEN_KEY = 'task-list-auth-token';

export function getAuthToken(): string | null {
  return typeof window === 'undefined' ? null : localStorage.getItem(AUTH_TOKEN_KEY);
}

export function setAuthToken(token: string): void {
  if (typeof window !== 'undefined') localStorage.setItem(AUTH_TOKEN_KEY, token);
}

export function clearAuthToken(): void {
  if (typeof window !== 'undefined') localStorage.removeItem(AUTH_TOKEN_KEY);
}

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = getAuthToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(input, { ...init, headers });
  if (response.status === 401 && token && getAuthToken() === token && typeof window !== 'undefined') {
    clearAuthToken();
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
  }
  return response;
}
