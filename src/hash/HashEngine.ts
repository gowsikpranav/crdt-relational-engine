import { createHash } from "node:crypto";

import { CanonicalSerializer, type CanonicalJson } from "./CanonicalSerializer.ts";

export class HashEngine {
  static sha256(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
  }

  static hashCanonical(value: CanonicalJson): string {
    return HashEngine.sha256(CanonicalSerializer.serialize(value));
  }
}
