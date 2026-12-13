/**
 * The one seam every request to a control plane — its runner protocol, its
 * deploy API and a session's front — is authorized through: the control
 * plane sign-in's DPoP-bound access token and a proof signed per request
 * (`identity-credentials.ts`), which is why the headers are asked per request
 * with the method and URL a proof names. No message, log line or stored
 * status carries a token.
 */
export interface RunnerCredentials {
  /** The headers authorizing one request. Asked again for every attempt, so
   *  each carries a fresh proof. */
  headers(request: { method: string; url: string }): Promise<Record<string, string>>;
  /** Whether a request the runner refused is worth one more attempt with new
   *  headers (an expired access token, renewed). `sent` is the object `headers`
   *  answered for that very request. Absent: never. */
  retry?(response: Response, sent: Record<string, string>): Promise<boolean>;
  /** The same owner's credentials at another origin it reaches — a session's
   *  front at `sessionUrl`, whose tokens are for that origin. Absent: none. */
  at?(origin: string): RunnerCredentials;
}
