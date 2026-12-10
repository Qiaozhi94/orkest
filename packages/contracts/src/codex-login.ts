/** F054: only an executor id and a host-issued attempt id cross the Remote boundary. */
export type CodexLoginRequest =
  | { readonly kind: 'begin' | 'terminal'; readonly executorId: string }
  | { readonly kind: 'status' | 'cancel'; readonly executorId: string; readonly attemptId: string }

export type CodexLoginOutcome =
  | { readonly kind: 'complete' }
  | { readonly kind: 'failed'; readonly reason: string }

export type CodexLoginReply = CodexLoginOutcome
  | { readonly kind: 'pending' }
  | { readonly kind: 'challenge'; readonly attemptId: string; readonly verificationUrl: string; readonly userCode: string; readonly expiresAt: number }
  | { readonly kind: 'terminal'; readonly command: string; readonly expiresAt: number }
