/** The only wording the UI may use for encryption state. "Encrypted" requires a completed handshake. */
export function securityLabel(p: { phase: string; encrypted: boolean }): string {
  if (p.phase === 'connected') return p.encrypted ? '🔒 End-to-end encrypted' : '⚠ Connection not secure';
  if (p.phase === 'failed') return '⚠ No secure connection (failed)';
  if (p.phase === 'connecting' || p.phase === 'accepted') return 'Verifying peer and setting up encryption…';
  return 'Not encrypted yet';
}
