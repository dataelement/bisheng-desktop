export function isPlatformCookie(value: string): boolean
export class NativeSessionProbe {
  clear(): void
  check(auth: {
    base: string, access_token: string, session_id?: string, user?: { id?: string }, tenant?: { id?: string }
  }, fetchImpl: (url: string, init: RequestInit) => Promise<Response>, recheck?: boolean): Promise<boolean>
}
