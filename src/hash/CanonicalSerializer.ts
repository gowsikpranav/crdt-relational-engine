import type { ScalarValue } from "../core/types.ts";

export type CanonicalJson =
  | ScalarValue
  | readonly CanonicalJson[]
  | { readonly [key: string]: CanonicalJson };

export class CanonicalSerializer {
  static serialize(value: CanonicalJson): string {
    if (value === null || typeof value !== "object") {
      return JSON.stringify(value);
    }

    if (Array.isArray(value)) {
      return `[${value.map((item) => CanonicalSerializer.serialize(item)).join(",")}]`;
    }

    const objectValue = value as { readonly [key: string]: CanonicalJson };

    return `{${Object.keys(objectValue)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${CanonicalSerializer.serialize(objectValue[key])}`)
      .join(",")}}`;
  }

  static encode(value: CanonicalJson): Uint8Array {
    return new TextEncoder().encode(CanonicalSerializer.serialize(value));
  }
}
