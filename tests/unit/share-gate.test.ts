import { describe, expect, it } from 'vitest';
import { LocalSender } from '../../src/core/local';

describe('screen share gate', () => {
  it('blanks media before any viewer is verified', async () => {
    const track = { enabled: true };
    const s = new LocalSender({ stream: { getTracks: () => [track] } as unknown as MediaStream });
    await s.start();
    expect(track.enabled).toBe(false);
    s.close();
  });
});
