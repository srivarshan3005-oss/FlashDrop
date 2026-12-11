/** Six-digit-only pairing is intentionally fail-closed until a vetted PAKE is integrated. */
import { describe, expect, it } from 'vitest';
import { LobbyApi } from '../../src/core/lobby';
import { SenderHub } from '../../src/app/hub';
import { joinWithPairingCode } from '../../src/app/session';

const ID = 'I'.repeat(43), FP = 'F'.repeat(43), SENDER = 'S'.repeat(22), TOK = 'T'.repeat(22);
const cfg = { httpBase: 'https://svc.example', wsBase: 'wss://svc.example' };

describe('six-digit pairing fail-closed policy', () => {
  it('does not create a code through the lobby API', async () => {
    const api = new LobbyApi(cfg);
    await expect(api.createCode({ id: ID, senderToken: SENDER, joinToken: TOK, ttlMs: 60_000, max: 8 }, FP, false))
      .rejects.toThrow(/disabled until audited PAKE/i);
  });

  it('does not redeem a code through the lobby API', async () => {
    await expect(new LobbyApi(cfg).redeemCode('123456')).rejects.toThrow(/disabled until audited PAKE/i);
  });

  it('does not expose code creation through the sender hub', async () => {
    const hub = new SenderHub({ lobbyApi: {} } as unknown as ConstructorParameters<typeof SenderHub>[0], []);
    await expect(hub.pairingCode()).rejects.toThrow(/disabled until audited PAKE/i);
  });

  it('does not join from a six-digit code through the application session', async () => {
    await expect(joinWithPairingCode('123456')).rejects.toThrow(/disabled until audited PAKE/i);
  });
});
