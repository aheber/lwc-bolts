// Templates being edited: an expression someone is still typing, such as `{configuration.}` or
// `{format(}`, is one the compiler can't parse, and it drops the whole element (or the whole run of text)
// around it, so nothing in it is checked and the editor has nothing to complete. Before parsing, each one
// is repaired to an expression that parses, in two ways:
//
// - Trimming: an unfinished member access loses its `.` (`{configuration.}` is parsed as
//   `{configuration}`), which is replaced by as many spaces, so no offset changes. The converter writes
//   the `.` back after the expression (`$cmp.configuration.`), where TypeScript completes its members.
// - Inserting: a missing operand is given a made-up name (PLACEHOLDER), and what's left open is closed
//   (`{format(}` is parsed as `{format(__lwcUnfinished)}`). The converter writes the name as an object
//   literal of the component, around the expression's own `}`, so the editor completes the component's
//   members where it was inserted.
//
// The converter works with the repaired template, and its offsets; `toOriginal` maps them back.
import type { CompilerDiagnostic, ParsedTemplate } from "./ast.ts";

/** The name an expression is given where it's missing one. Nothing else is called this. */
export const PLACEHOLDER = "__lwcUnfinished";

/** Text trimmed from an expression, replaced by as many spaces, so the offsets are the template's. */
export interface Trim {
  /** The offset in the repaired template where the trimmed text was: the end of what's left. */
  start: number;
  /** The offset of the trimmed text in the template as it's written. */
  originalStart: number;
  /** The trimmed text, as it is in the template. */
  text: string;
  /** Where the spaces that replaced it are in the repaired template: in the expression, or after its `}`. */
  padding: { start: number; end: number };
}

/** Text inserted into an expression. */
export interface Insert {
  /** The offset in the repaired template where it was inserted. */
  start: number;
  /** The offset in the template as it's written where it was inserted. */
  originalStart: number;
  text: string;
  /** Whether it starts with PLACEHOLDER, which is where the expression's next operand is being typed. */
  placeholderFirst: boolean;
}

/** A piece of a range of the repaired template, as the converter writes it (see `Repairs.pieces`). */
export type RepairPiece =
  | { kind: "text"; start: number; end: number }
  | { kind: "inserted"; start: number; end: number; insert: Insert }
  | { kind: "trimmed"; trim: Trim };

/** How a template was repaired: what was trimmed and inserted, and how its offsets map back. */
export class Repairs {
  readonly trims: Trim[] = [];
  readonly inserts: Insert[] = [];

  get size(): number {
    return this.trims.length + this.inserts.length;
  }

  /** The offset in the template as it's written of an offset in the repaired template. Inserted text maps to where it was inserted. */
  toOriginal(position: number): number {
    let shift = 0;
    for (const insert of this.inserts) {
      if (position <= insert.start) {
        break;
      }
      if (position < insert.start + insert.text.length) {
        return insert.originalStart;
      }
      shift += insert.text.length;
    }
    return position - shift;
  }

  /** The insert at an offset of the repaired template that starts with PLACEHOLDER, if one does. */
  placeholderAt(position: number): Insert | undefined {
    return this.inserts.find((insert) => insert.placeholderFirst && insert.start === position);
  }

  /**
   * A range of the repaired template in pieces: its text, the text inserted in it, and text trimmed from
   * it, where it was trimmed, without the spaces that replaced it. A trim at the range's end is left to
   * the range that starts there, or to the converter at an expression's end.
   */
  pieces(start: number, end: number): RepairPiece[] {
    type Cut = { at: number; piece: RepairPiece; skip: number };
    const cuts: Cut[] = [];
    for (const trim of this.trims) {
      if (trim.start >= start && trim.start < end) {
        const inside = trim.padding.start === trim.start;
        cuts.push({ at: trim.start, piece: { kind: "trimmed", trim }, skip: inside ? trim.padding.end - trim.padding.start : 0 });
      }
    }
    for (const insert of this.inserts) {
      // the part of it in the range: a range can start or end in an insert, at a name inserted after another
      const from = Math.max(start, insert.start);
      const to = Math.min(end, insert.start + insert.text.length);
      if (from < to) {
        cuts.push({ at: from, piece: { kind: "inserted", start: from, end: to, insert }, skip: to - from });
      }
    }
    // a trim before what's inserted at the same offset: `{f(a.}` is `f(a.` then `)`
    cuts.sort((a, b) => a.at - b.at || (a.piece.kind === "trimmed" ? -1 : 1));
    const pieces: RepairPiece[] = [];
    let position = start;
    for (const { at, piece, skip } of cuts) {
      if (at > position) {
        pieces.push({ kind: "text", start: position, end: at });
      }
      pieces.push(piece);
      position = Math.max(position, Math.min(end, at + skip));
    }
    if (position < end) {
      pieces.push({ kind: "text", start: position, end });
    }
    return pieces;
  }

  /** The trim whose text ends an expression at `position`, if one does. */
  trimAt(position: number): Trim | undefined {
    return this.trims.find((trim) => trim.start === position);
  }

  /** Records an insert at `start` of the repaired template, moving what's recorded after it along. */
  insert(start: number, text: string, placeholderFirst: boolean): void {
    const originalStart = this.toOriginal(start);
    for (const trim of this.trims) {
      // a trim where the text is inserted stays before it: `{f(a.}` is `f(a` then `.` then `)`
      if (trim.start > start) {
        trim.start += text.length;
      }
      if (trim.padding.start >= start) {
        trim.padding = { start: trim.padding.start + text.length, end: trim.padding.end + text.length };
      }
    }
    for (const other of this.inserts) {
      if (other.start >= start) {
        other.start += text.length;
      }
    }
    this.inserts.push({ start, originalStart, text, placeholderFirst });
    this.inserts.sort((a, b) => a.start - b.start);
  }
}

/** A template with its unfinished expressions repaired, how it parsed, and how it was repaired. */
export interface RepairedTemplate {
  /** The template as it was parsed: the original, or the original with its unfinished expressions repaired. */
  source: string;
  parsed: ParsedTemplate;
  /**
   * The errors to report, at offsets in the template as it's written: each unfinished expression's, and
   * the repaired template's own. Not the errors of the template as it's written, as those are only its
   * first unfinished expression in each element, and errors that follow from the compiler dropping it
   * (an `lwc:elseif` whose `lwc:if` it dropped).
   */
  errors: CompilerDiagnostic[];
  repairs: Repairs;
}

/** The compiler's code for an expression it can't parse. */
const INVALID_EXPRESSION = "LWC1083";

/** How many times a template is parsed again, as a repair can uncover an error the compiler skipped. */
const MAX_PASSES = 10;

/** Where an expression is, which changes what's valid in it and where a trim's spaces go. */
type Place = "text" | "quoted" | "unquoted";

/** An expression in the template: its braces' offsets, and where it is. */
interface Braces {
  open: number;
  close: number;
  place: Place;
}

/** How to repair an expression: what to trim from its end, and what to insert before its `}` after that. */
interface Rewrite {
  braces: Braces;
  trim?: { start: number; text: string };
  insert?: { text: string; placeholderFirst: boolean };
}

/**
 * Parses a template, repairing its unfinished expressions until it parses or nothing more can be
 * repaired. A template with no unfinished expressions is parsed once, as it is, as is one that repairing
 * doesn't make any better. Empty braces in an unquoted attribute (`value={}`), which the compiler takes
 * as the text `{}`, are given a PLACEHOLDER too, as they're where an expression is about to be typed.
 */
export function repairTemplate(content: string, parse: (source: string) => ParsedTemplate): RepairedTemplate {
  const original = parse(content);
  const repairs = new Repairs();
  let source = content;
  let parsed = original;
  /** The errors that repairs were made for, which the repaired template no longer has, at original offsets. */
  const unfinishedErrors: CompilerDiagnostic[] = [];
  /** The `{` of each expression tried, at its original offset, so each is tried once. */
  const tried = new Set<number>();
  const valid = (rewrite: Rewrite, expression: string) => parse(miniTemplate(rewrite.braces.place, expression)).errors.length === 0;

  const rewrites: Rewrite[] = emptyAttributes(source)
    .map((braces) => ({ braces, insert: { text: PLACEHOLDER, placeholderFirst: true } }))
    .filter((rewrite) => valid(rewrite, PLACEHOLDER));
  rewrites.forEach((rewrite) => tried.add(rewrite.braces.open));
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    for (const error of parsed.errors) {
      const { message, location } = error;
      if (!message.startsWith(INVALID_EXPRESSION) || location?.start === undefined || location.length === undefined) {
        continue;
      }
      let repaired = false;
      for (const braces of expressionsIn(source, location.start, location.start + location.length)) {
        const key = repairs.toOriginal(braces.open);
        if (tried.has(key)) {
          continue;
        }
        tried.add(key);
        const rewrite = rewriteExpression(source, braces);
        if (rewrite !== undefined && valid(rewrite, rewritten(source, rewrite))) {
          rewrites.push(rewrite);
          repaired = true;
        }
      }
      if (repaired) {
        const start = repairs.toOriginal(location.start);
        unfinishedErrors.push({
          ...error,
          location: { ...location, start, length: repairs.toOriginal(location.start + location.length) - start },
        });
      }
    }
    if (rewrites.length === 0) {
      break;
    }
    // from the end, so each one's offsets are as they were found
    for (const rewrite of rewrites.sort((a, b) => b.braces.open - a.braces.open)) {
      source = apply(source, rewrite, repairs);
    }
    rewrites.length = 0;
    parsed = parse(source);
  }
  if (repairs.size === 0 || (original.root !== undefined && parsed.root === undefined) || parsed.errors.length > original.errors.length) {
    return { source: content, parsed: original, errors: original.errors, repairs: new Repairs() };
  }
  const remaining = parsed.errors.map((error) => {
    if (error.location?.start === undefined) {
      return error;
    }
    const start = repairs.toOriginal(error.location.start);
    const end = repairs.toOriginal(error.location.start + (error.location.length ?? 0));
    return { ...error, location: { ...error.location, start, length: end - start } };
  });
  // a run of text with an expression that couldn't be repaired is still reported, once
  const at = ({ location }: CompilerDiagnostic) => `${location?.start}:${location?.length}`;
  const reported = new Set(remaining.map(at));
  const errors = [...unfinishedErrors.filter((error) => !reported.has(at(error))), ...remaining].sort(
    (a, b) => (a.location?.start ?? 0) - (b.location?.start ?? 0),
  );
  return { source, parsed, errors, repairs };
}

/** A template with just an expression, in the same place, to see whether it parses there. */
function miniTemplate(place: Place, expression: string): string {
  switch (place) {
    case "text":
      return `<template><p>{${expression}}</p></template>`;
    case "quoted":
      return `<template><p title="{${expression}}"></p></template>`;
    case "unquoted":
      return `<template><p title={${expression}}></p></template>`;
  }
}

/** An expression's text as a rewrite leaves it. */
function rewritten(source: string, { braces, trim, insert }: Rewrite): string {
  let expression = source.slice(braces.open + 1, braces.close);
  if (trim !== undefined) {
    expression = expression.slice(0, trim.start - braces.open - 1) + expression.slice(trim.start - braces.open - 1 + trim.text.length);
  }
  return expression + (insert?.text ?? "");
}

/** Applies a rewrite to the repaired template, recording it in `repairs`. */
function apply(source: string, { braces, trim, insert }: Rewrite, repairs: Repairs): string {
  let close = braces.close;
  if (trim !== undefined) {
    const length = trim.text.length;
    const spaces = " ".repeat(length);
    const before = source.slice(0, trim.start);
    // in an unquoted attribute (`value={a.}`), a space inside the braces would end the attribute there,
    // so they go after its `}` (`value={a} `). Elsewhere they go before it: a quoted attribute must end
    // with it (`value="{a }"`), and in text either is just whitespace.
    let padding: Trim["padding"];
    if (braces.place === "unquoted") {
      source = before + "}" + spaces + source.slice(trim.start + length + 1);
      padding = { start: trim.start + 1, end: trim.start + 1 + length };
      close = trim.start;
    } else {
      source = before + spaces + source.slice(trim.start + length);
      padding = { start: trim.start, end: trim.start + length };
    }
    repairs.trims.push({ start: trim.start, originalStart: repairs.toOriginal(trim.start), text: trim.text, padding });
  }
  if (insert !== undefined) {
    source = source.slice(0, close) + insert.text + source.slice(close);
    repairs.insert(close, insert.text, insert.placeholderFirst);
  }
  return source;
}

/** The empty braces of unquoted attributes, `name={}`, which the compiler takes as text. */
function emptyAttributes(source: string): Braces[] {
  return [...source.matchAll(/=\{\}/g)].map((match) => ({ open: match.index + 1, close: match.index + 2, place: "unquoted" }));
}

/** The expressions between `start` and `end`: each `{` and the `}` that closes it. */
function expressionsIn(source: string, start: number, end: number): Braces[] {
  const found: Braces[] = [];
  let open = source.indexOf("{", start);
  while (open !== -1 && open < end) {
    const close = closingBrace(source, open);
    if (close === undefined || close >= end) {
      break;
    }
    const place: Place = source[open - 1] === "=" ? "unquoted" : /=["']$/.test(source.slice(open - 2, open)) ? "quoted" : "text";
    found.push({ open, close, place });
    open = source.indexOf("{", close);
  }
  return found;
}

/** The `}` that closes the expression opening at `open`, skipping strings and object literals' braces. */
function closingBrace(source: string, open: number): number | undefined {
  let depth = 0;
  for (let i = open + 1; i < source.length; i++) {
    const character = source[i]!;
    if (character === "'" || character === '"' || character === "`") {
      const end = source.indexOf(character, i + 1);
      if (end === -1) {
        return undefined;
      }
      i = end;
    } else if (character === "{") {
      depth++;
    } else if (character === "}") {
      if (depth === 0) {
        return i;
      }
      depth--;
    }
  }
  return undefined;
}

/**
 * An unfinished ending: a `.` or `?.` with nothing after it. Group 1 is what it follows, which must be
 * something with members: a name, a call or an index. Group 2 is what's trimmed.
 */
const UNFINISHED_MEMBER = /([\w$]+|[)\]])(\s*\??\.\s*)$/;

/** What an expression can end with where it needs an operand after it. */
const NEEDS_OPERAND = /(?:[-+*/%&|^!~<>=?:,([]|\.\.\.)$/;

const CLOSERS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

/**
 * How to repair an expression so it parses, or undefined when there's nothing it can do: trim an
 * unfinished member access, then give a missing operand a PLACEHOLDER, give a conditional without its
 * `:` one, and close what's left open.
 */
function rewriteExpression(source: string, braces: Braces): Rewrite | undefined {
  let expression = source.slice(braces.open + 1, braces.close);
  const rewrite: Rewrite = { braces };
  const member = UNFINISHED_MEMBER.exec(expression);
  // `{1.}` is a number
  if (member !== null && !/^\d/.test(member[1]!)) {
    const start = member.index + member[1]!.length;
    rewrite.trim = { start: braces.open + 1 + start, text: member[2]! };
    expression = expression.slice(0, start);
  }
  const shape = scan(expression);
  if (shape === undefined) {
    return rewrite.trim === undefined ? undefined : rewrite;
  }
  const code = expression.trimEnd();
  // templates can't assign, so a lone `=` is the start of `==` or `=>`, either of which parses with a
  // name after it: `==` does in any expression, and in an arrow function's head too
  const comparison = /(^|[^=!<>])=$/.test(code);
  const needsOperand = !comparison && (code === "" || (NEEDS_OPERAND.test(code) && !/(\+\+|--|\?\.)$/.test(code)));
  let text = comparison ? `=${PLACEHOLDER}` : needsOperand ? PLACEHOLDER : "";
  // innermost first: each level's conditionals get their other branch, then its bracket is closed
  for (const { opener, conditionals } of shape.toReversed()) {
    text += `:${PLACEHOLDER}`.repeat(conditionals) + (opener === undefined ? "" : CLOSERS[opener]);
  }
  if (text !== "") {
    rewrite.insert = { text, placeholderFirst: needsOperand };
  }
  return rewrite.trim === undefined && rewrite.insert === undefined ? undefined : rewrite;
}

/** A level of an expression: the top, or inside a bracket, with its conditionals (`a ? b`) that have no `:`. */
interface Level {
  opener?: string;
  conditionals: number;
}

/**
 * What's open at the end of an expression, outermost first: the top level, and each bracket that isn't
 * closed. Undefined when it can't tell, for a string that doesn't end or a bracket closed by the wrong one.
 */
function scan(expression: string): Level[] | undefined {
  const levels: Level[] = [{ conditionals: 0 }];
  for (let i = 0; i < expression.length; i++) {
    const character = expression[i]!;
    const level = levels.at(-1)!;
    if (character === "'" || character === '"' || character === "`") {
      const end = expression.indexOf(character, i + 1);
      if (end === -1) {
        return undefined;
      }
      i = end;
    } else if (character in CLOSERS) {
      levels.push({ opener: character, conditionals: 0 });
    } else if (character === ")" || character === "]" || character === "}") {
      if (levels.length === 1 || CLOSERS[levels.pop()!.opener!] !== character) {
        return undefined;
      }
    } else if (character === "?") {
      // not `?.` (an optional member, unless a number follows: `a?.5:b`) or `??`
      if (expression[i + 1] === "?") {
        i++;
      } else if (expression[i + 1] !== "." || /\d/.test(expression[i + 2] ?? "")) {
        level.conditionals++;
      }
    } else if (character === ":" && level.conditionals > 0) {
      // an object literal's `:` is in its own level
      level.conditionals--;
    }
  }
  return levels;
}
