declare module 'noise-handshake' {
  interface NoiseOptions { psk?: Uint8Array; curve?: unknown }
  export default class Noise {
    constructor(pattern: string, initiator: boolean, staticKeypair?: unknown, opts?: NoiseOptions);
    initialise(prologue: Uint8Array, remoteStatic?: Uint8Array): void;
    send(payload?: Uint8Array): Uint8Array;
    recv(message: Uint8Array): Uint8Array;
    readonly complete: boolean;
    readonly tx: Uint8Array | null;
    readonly rx: Uint8Array | null;
    destroy?(): void;
  }
}
