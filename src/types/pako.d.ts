declare module "pako" {
  export function deflate(input: Uint8Array | ArrayBuffer | string, options?: Record<string, unknown>): Uint8Array;
  export function deflateRaw(input: Uint8Array | ArrayBuffer | string, options?: Record<string, unknown>): Uint8Array;
  export function inflate(input: Uint8Array | ArrayBuffer, options?: Record<string, unknown>): Uint8Array;
  export function inflateRaw(input: Uint8Array | ArrayBuffer, options?: Record<string, unknown>): Uint8Array;

  const pako: {
    deflate: typeof deflate;
    deflateRaw: typeof deflateRaw;
    inflate: typeof inflate;
    inflateRaw: typeof inflateRaw;
  };

  export default pako;
}

