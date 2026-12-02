import { TextBuilder } from "../../text-builder.ts";
import type { MapPair } from "../../types.ts";

/**
 * Writes virtual text, recording which parts map to which template text, in indented lines and blocks.
 * Offsets are the repaired template's (see repairTemplate), but for what's written with `writeOriginal`;
 * `originalMapData` maps them all back.
 */
export class Writer extends TextBuilder {
  indent = "";
  /** The map pairs whose offsets are already the template's as it's written. */
  readonly #original = new Set<MapPair>();

  /** Writes text mapped to offsets in the template as it's written, rather than the repaired template. */
  writeOriginal(text: string, start: number, end: number, features?: number): void {
    this.write(text, start, end, features);
    this.mapData.slice(-2).forEach((pair) => this.#original.add(pair));
  }

  /** The map data, with each of the repaired template's offsets mapped back by `toOriginal`. */
  originalMapData(toOriginal: (position: number) => number): MapPair[] {
    return this.mapData.map((pair) => (this.#original.has(pair) ? pair : { ...pair, sourcePos: toOriginal(pair.sourcePos) }));
  }

  /** Writes text mapped to `length` characters at `position`, or unmapped text without somewhere to map it to. */
  writeAt(text: string, position: number | undefined, length: number, features?: number): void {
    if (position === undefined || length === 0) {
      this.write(text);
    } else {
      this.write(text, position, position + length, features);
    }
  }

  line(build: () => void): void {
    this.write(this.indent);
    build();
    this.write("\n");
  }

  block(open: () => void, body: () => void): void {
    this.line(() => {
      const start = this.text.length;
      open();
      // a block that only scopes variables has nothing before its brace
      this.write(this.text.length === start ? "{" : " {");
    });
    const outer = this.indent;
    this.indent += "  ";
    body();
    this.indent = outer;
    this.line(() => this.write("}"));
  }
}
