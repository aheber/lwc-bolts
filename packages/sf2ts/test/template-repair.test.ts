// Trimming unfinished expressions from a template being edited, so the compiler parses the rest of it.
// How the trimmed text is written back, and what TypeScript makes of it, is in template.test.ts (the
// converter) and typescript-content-mapper's e2e.test.ts (completions).
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { loadTemplateCompiler, type TemplateCompiler } from "../src/lightning-component-bundle/templates/ast.ts";
import { PLACEHOLDER as P, repairTemplate, type RepairedTemplate } from "../src/lightning-component-bundle/templates/repair.ts";

/** Below complex expressions' version, and at it (see hasComplexExpressions). */
const API_VERSIONS = [62, 66] as const;

let compiler: TemplateCompiler;
before(async () => {
  compiler = await loadTemplateCompiler();
});

const repair = (content: string, apiVersion: number) => repairTemplate(content, (source) => compiler.parse(source, apiVersion));

/** The codes of a parse's errors, such as `LWC1083`. */
const codes = (errors: { message: string }[]) => errors.map(({ message }) => /LWC\d+/.exec(message)?.[0] ?? message);

/** How many nodes a parse has, all the way down: what trimming gets back. */
function nodeCount(node: unknown): number {
  if (node === null || typeof node !== "object") {
    return 0;
  }
  const children = (node as { children?: unknown[] }).children ?? [];
  return 1 + children.reduce<number>((sum, child) => sum + nodeCount(child), 0);
}

/**
 * Checks that every character of the repaired template that repairing didn't add or move maps back to
 * the same character in the template as it's written.
 */
function assertMapsBack(content: string, { source, repairs }: RepairedTemplate): void {
  const changed = new Set<number>();
  for (const insert of repairs.inserts) {
    for (let i = insert.start; i < insert.start + insert.text.length; i++) changed.add(i);
  }
  for (const trim of repairs.trims) {
    for (let i = trim.padding.start; i < trim.padding.end; i++) changed.add(i);
    changed.add(trim.start); // an unquoted attribute's `}` moves there
  }
  for (let i = 0; i < source.length; i++) {
    if (!changed.has(i)) {
      assert.equal(content[repairs.toOriginal(i)], source[i], `offset ${i} of ${JSON.stringify(source)}`);
    }
  }
  assert.equal(repairs.toOriginal(source.length), content.length);
}

interface Case {
  name: string;
  /** The template as it's written. */
  content: string;
  /** The template as it's parsed, with its unfinished expressions trimmed. */
  trimmed: string;
  /** What's trimmed, in order. */
  texts: string[];
  /** The API versions it applies at, when not both. */
  apiVersions?: readonly number[];
}

const CASES: Case[] = [
  {
    name: "a member access in an unquoted attribute, with the spaces after its brace",
    content: "<template><p title={settings.}></p></template>",
    trimmed: "<template><p title={settings} ></p></template>",
    texts: ["."],
  },
  {
    name: "an optional member access",
    content: "<template><p title={settings?.}></p></template>",
    trimmed: "<template><p title={settings}  ></p></template>",
    texts: ["?."],
  },
  {
    name: "a member access of a member",
    content: "<template><p title={settings.data.}></p></template>",
    trimmed: "<template><p title={settings.data} ></p></template>",
    texts: ["."],
  },
  {
    name: "the last attribute of a self-closing void element",
    content: "<template><input value={settings.}/></template>",
    trimmed: "<template><input value={settings} /></template>",
    texts: ["."],
  },
  {
    name: "an attribute followed by others, which are kept",
    content: '<template><lightning-input value={config.} name="x" onblur={handleBlur}></lightning-input></template>',
    trimmed: '<template><lightning-input value={config}  name="x" onblur={handleBlur}></lightning-input></template>',
    texts: ["."],
  },
  {
    name: "an attribute across lines",
    content: '<template>\n  <p\n    title={settings.}\n    class="x"></p>\n</template>',
    trimmed: '<template>\n  <p\n    title={settings} \n    class="x"></p>\n</template>',
    texts: ["."],
  },
  {
    name: "text, with the spaces inside its braces",
    content: "<template><p>{settings.}</p></template>",
    trimmed: "<template><p>{settings }</p></template>",
    texts: ["."],
  },
  {
    name: "text directly in the root template, which otherwise loses all of the root's children",
    content: "<template>{settings.}<p>{title}</p></template>",
    trimmed: "<template>{settings }<p>{title}</p></template>",
    texts: ["."],
  },
  {
    name: "text among literal text and other expressions",
    content: "<template><p>Hi {name}, {settings.} and {title}</p></template>",
    trimmed: "<template><p>Hi {name}, {settings } and {title}</p></template>",
    texts: ["."],
  },
  {
    name: "text with whitespace around the dot, which is trimmed with it",
    content: "<template><p>{settings . }</p></template>",
    trimmed: "<template><p>{settings   }</p></template>",
    texts: [" . "],
  },
  {
    name: "text with a line break after the dot",
    content: "<template><p>{settings.\n}</p></template>",
    trimmed: "<template><p>{settings  }</p></template>",
    texts: [".\n"],
  },
  {
    name: "several in one element",
    content: "<template><p title={a.} class={b?.}>{c.}</p></template>",
    trimmed: "<template><p title={a}  class={b}  >{c }</p></template>",
    texts: [".", "?.", "."],
  },
  {
    name: "several in nested elements",
    content: "<template><div title={a.}><p title={b.}>{c.}</p></div></template>",
    trimmed: "<template><div title={a} ><p title={b} >{c }</p></div></template>",
    texts: [".", ".", "."],
  },
  {
    name: "a directive",
    content: "<template><template lwc:if={settings.}><p></p></template></template>",
    trimmed: "<template><template lwc:if={settings} ><p></p></template></template>",
    texts: ["."],
  },
  {
    name: "a loop's list",
    content: '<template><template for:each={settings.} for:item="row"><p key={row}></p></template></template>',
    trimmed: '<template><template for:each={settings}  for:item="row"><p key={row}></p></template></template>',
    texts: ["."],
  },
  {
    name: "a loop variable",
    content: '<template><template for:each={rows} for:item="row"><p key={row.}>{row.}</p></template></template>',
    trimmed: '<template><template for:each={rows} for:item="row"><p key={row} >{row }</p></template></template>',
    texts: [".", "."],
  },
  {
    name: "an event handler",
    content: "<template><button onclick={handlers.}></button></template>",
    trimmed: "<template><button onclick={handlers} ></button></template>",
    texts: ["."],
  },
  {
    name: "a quoted complex expression, with the spaces inside its braces",
    content: '<template><p title="{settings.}"></p></template>',
    trimmed: '<template><p title="{settings }"></p></template>',
    texts: ["."],
    apiVersions: [66],
  },
  {
    name: "a complex expression's last member",
    content: '<template><p title="{title ?? settings.}"></p></template>',
    trimmed: '<template><p title="{title ?? settings }"></p></template>',
    texts: ["."],
    apiVersions: [66],
  },
  {
    name: "a member of a call's result",
    content: "<template><p>{format(title).}</p></template>",
    trimmed: "<template><p>{format(title) }</p></template>",
    texts: ["."],
    apiVersions: [66],
  },
  {
    name: "a member of an index",
    content: "<template><p>{rows[0].}</p></template>",
    trimmed: "<template><p>{rows[0] }</p></template>",
    texts: ["."],
    apiVersions: [66],
  },
];

describe("repairTemplate", () => {
  describe("trimming", () => {
    for (const { name, content, trimmed, texts, apiVersions = API_VERSIONS } of CASES) {
      for (const apiVersion of apiVersions) {
        it(`trims ${name} (API ${apiVersion})`, () => {
          const result = repair(content, apiVersion);
          assert.equal(result.source, trimmed);
          assert.deepEqual(
            result.repairs.trims.toSorted((a, b) => a.start - b.start).map((trim) => trim.text),
            texts,
          );
          for (const trim of result.repairs.trims) {
            assert.equal(
              content.slice(trim.originalStart, trim.originalStart + trim.text.length),
              trim.text,
              "a trim is where it is in the template",
            );
          }
          assert.deepEqual(result.repairs.inserts, []);
          assert.equal(result.source.length, content.length, "every offset is the same");
          assertMapsBack(content, result);
          assert.deepEqual(codes(result.parsed.errors), [], "the trimmed template parses");
          assert.ok(codes(result.errors).includes("LWC1083"), "the template's own errors are kept, to report");
          assert.ok(
            nodeCount(result.parsed.root) > nodeCount(compiler.parse(content, apiVersion).root),
            "it gets back what the compiler dropped",
          );
        });
      }
    }

    it("leaves a number's dot alone, which isn't unfinished", () => {
      const content = "<template><p>{1.} {settings.}</p></template>";
      const result = repair(content, 66);
      assert.deepEqual(
        result.repairs.trims.map((trim) => trim.text),
        ["."],
      );
      assert.equal(result.source, "<template><p>{1.} {settings }</p></template>");
    });

    it("leaves literal text alone, outside of an expression", () => {
      const content = "<template><p>a.} {settings.}</p></template>";
      const result = repair(content, 62);
      assert.equal(result.source, "<template><p>a.} {settings }</p></template>");
    });
  });

  describe("inserting", () => {
    interface InsertCase {
      name: string;
      content: string;
      /** The template as it's parsed. */
      repaired: string;
      /** What's inserted, in order. */
      inserted: string[];
      /** What's trimmed, when anything is. */
      trimmed?: string[];
      apiVersions?: readonly number[];
      /** Whether the compiler reports the template as it's written: not empty braces in an unquoted attribute. */
      reported?: boolean;
    }
    const INSERT_CASES: InsertCase[] = [
      {
        name: "a name in empty braces in text",
        content: "<template><p>{ }</p></template>",
        repaired: `<template><p>{ ${P}}</p></template>`,
        inserted: [P],
      },
      {
        name: "a name in empty braces in text, without a space",
        content: "<template><p>{}</p></template>",
        repaired: `<template><p>{${P}}</p></template>`,
        inserted: [P],
        apiVersions: [66], // below it, `{}` in text is text
      },
      {
        name: "a name in an unquoted attribute's empty braces, which the compiler takes as text",
        content: '<template><p title={} class="x"></p></template>',
        repaired: `<template><p title={${P}} class="x"></p></template>`,
        inserted: [P],
        reported: false,
      },
      {
        name: "a name after a binary operator",
        content: "<template><p>{title + }</p></template>",
        repaired: `<template><p>{title + ${P}}</p></template>`,
        inserted: [P],
        apiVersions: [66],
      },
      {
        name: "a name right after an operator",
        content: "<template><p>{title +}</p></template>",
        repaired: `<template><p>{title +${P}}</p></template>`,
        inserted: [P],
        apiVersions: [66],
      },
      {
        name: "a name after a logical operator",
        content: "<template><p>{hidden && }</p></template>",
        repaired: `<template><p>{hidden && ${P}}</p></template>`,
        inserted: [P],
        apiVersions: [66],
      },
      {
        name: "a name after ??",
        content: "<template><p>{title ?? }</p></template>",
        repaired: `<template><p>{title ?? ${P}}</p></template>`,
        inserted: [P],
        apiVersions: [66],
      },
      {
        name: "a name after a unary operator",
        content: "<template><p>{!}</p></template>",
        repaired: `<template><p>{!${P}}</p></template>`,
        inserted: [P],
        apiVersions: [66],
      },
      {
        name: "a name and a parenthesis in an unclosed call",
        content: "<template><p>{format(}</p></template>",
        repaired: `<template><p>{format(${P})}</p></template>`,
        inserted: [`${P})`],
        apiVersions: [66],
      },
      {
        name: "only a parenthesis after an argument being typed",
        content: "<template><p>{format(ti}</p></template>",
        repaired: "<template><p>{format(ti)}</p></template>",
        inserted: [")"],
        apiVersions: [66],
      },
      {
        name: "a name after a comma",
        content: "<template><p>{format(title, }</p></template>",
        repaired: `<template><p>{format(title, ${P})}</p></template>`,
        inserted: [`${P})`],
        apiVersions: [66],
      },
      {
        name: "a name and a bracket in an unclosed index",
        content: "<template><p>{rows[}</p></template>",
        repaired: `<template><p>{rows[${P}]}</p></template>`,
        inserted: [`${P}]`],
        apiVersions: [66],
      },
      {
        name: "what closes nested brackets, innermost first",
        content: "<template><p>{format(rows[}</p></template>",
        repaired: `<template><p>{format(rows[${P}])}</p></template>`,
        inserted: [`${P}])`],
        apiVersions: [66],
      },
      {
        name: "a parenthesis after trimming an unfinished member access in a call",
        content: "<template><p>{format(settings.}</p></template>",
        repaired: "<template><p>{format(settings )}</p></template>",
        inserted: [")"],
        trimmed: ["."],
        apiVersions: [66],
      },
      {
        name: "both branches of a conditional with neither",
        content: "<template><p>{hidden ? }</p></template>",
        repaired: `<template><p>{hidden ? ${P}:${P}}</p></template>`,
        inserted: [`${P}:${P}`],
        apiVersions: [66],
      },
      {
        name: "the other branch of a conditional without its :",
        content: "<template><p>{hidden ? title}</p></template>",
        repaired: `<template><p>{hidden ? title:${P}}</p></template>`,
        inserted: [`:${P}`],
        apiVersions: [66],
      },
      {
        name: "the other branch of a conditional after its :",
        content: "<template><p>{hidden ? title :}</p></template>",
        repaired: `<template><p>{hidden ? title :${P}}</p></template>`,
        inserted: [P],
        apiVersions: [66],
      },
      {
        name: "what finishes a lone =, which is the start of == or =>",
        content: '<template><button onclick="{(event) =}"></button><p>{title =}</p></template>',
        repaired: `<template><button onclick="{(event) ==${P}}"></button><p>{title ==${P}}</p></template>`,
        inserted: [`=${P}`, `=${P}`],
        apiVersions: [66],
      },
      {
        name: "a conditional's other branch inside a call, before its parenthesis",
        content: "<template><p>{format(hidden ?}</p></template>",
        repaired: `<template><p>{format(hidden ?${P}:${P})}</p></template>`,
        inserted: [`${P}:${P})`],
        apiVersions: [66],
      },
      {
        name: "an arrow function's body",
        content: '<template><button onclick="{(event) => }"></button></template>',
        repaired: `<template><button onclick="{(event) => ${P}}"></button></template>`,
        inserted: [P],
        apiVersions: [66],
      },
      {
        name: "a name in a quoted attribute",
        content: '<template><p title="{title + }"></p></template>',
        repaired: `<template><p title="{title + ${P}}"></p></template>`,
        inserted: [P],
        apiVersions: [66],
      },
      {
        name: "among literal text and other expressions, which keep their offsets",
        content: "<template><p>Hi {title}, {format(} and {hidden}</p></template>",
        repaired: `<template><p>Hi {title}, {format(${P})} and {hidden}</p></template>`,
        inserted: [`${P})`],
        apiVersions: [66],
      },
      {
        name: "several, in an element and its text, with trims among them",
        content: '<template><p title="{title + }" class={settings.}>{format(} {rows.}</p></template>',
        repaired: `<template><p title="{title + ${P}}" class={settings} >{format(${P})} {rows }</p></template>`,
        inserted: [P, `${P})`],
        trimmed: [".", "."],
        apiVersions: [66],
      },
    ];
    for (const { name, content, repaired, inserted, trimmed = [], apiVersions = API_VERSIONS, reported = true } of INSERT_CASES) {
      for (const apiVersion of apiVersions) {
        it(`inserts ${name} (API ${apiVersion})`, () => {
          const result = repair(content, apiVersion);
          assert.equal(result.source, repaired);
          assert.deepEqual(
            result.repairs.inserts.map((insert) => insert.text),
            inserted,
          );
          assert.deepEqual(
            result.repairs.trims.toSorted((a, b) => a.start - b.start).map((trim) => trim.text),
            trimmed,
          );
          for (const insert of result.repairs.inserts) {
            assert.equal(
              result.source.slice(insert.start, insert.start + insert.text.length),
              insert.text,
              "an insert is where it's recorded",
            );
            assert.equal(insert.placeholderFirst, insert.text.startsWith(P));
          }
          assertMapsBack(content, result);
          assert.deepEqual(codes(result.parsed.errors), [], "the repaired template parses");
          assert.equal(codes(result.errors).includes("LWC1083"), reported, "the template's own errors are kept, to report");
          for (const { location } of result.errors) {
            assert.ok(location!.start! + location!.length! <= content.length, "errors are at the template's offsets");
          }
        });
      }
    }

    it("maps offsets after several inserts back, and inserted text to where it was inserted", () => {
      const content = "<template><p>{format(} {rows[} {title}</p></template>";
      const result = repair(content, 66);
      const { repairs, source } = result;
      assert.equal(repairs.toOriginal(source.indexOf("title")), content.indexOf("title"));
      for (const insert of repairs.inserts) {
        assert.equal(repairs.toOriginal(insert.start + 1), insert.originalStart);
        assert.equal(content[insert.originalStart], "}", "it was inserted before the expression's }");
      }
    });

    it("reports the errors at the template's offsets, after what was inserted before them", () => {
      const content = "<template><p>{format(}</p><p lwc:else></p></template>";
      const result = repair(content, 66);
      const spans = result.errors.map(({ location }) => content.slice(location!.start, location!.start! + location!.length!));
      assert.ok(spans.includes("{format(}"), spans.join(", "));
      assert.deepEqual(codes(result.errors), ["LWC1083", ...codes(compiler.parse(content.replace("{format(}", "{x}"), 66).errors)]);
    });
  });

  it("parses a template that has nothing unfinished once, as it is", () => {
    const content =
      '<template><p title={settings.data}>{title}</p><template for:each={rows} for:item="row"><p key={row.id}></p></template></template>';
    let parses = 0;
    const result = repairTemplate(content, (source) => {
      parses++;
      return compiler.parse(source, 62);
    });
    assert.equal(parses, 1);
    assert.equal(result.source, content);
    assert.equal(result.repairs.size, 0);
    assert.deepEqual(result.errors, []);
  });

  it("keeps the template's other errors, and its unfinished expression's", () => {
    const content = "<template><p title={settings.}></p><p lwc:else></p></template>";
    const result = repair(content, 62);
    assert.deepEqual(codes(result.errors), codes(compiler.parse(content, 62).errors));
    assert.ok(codes(result.errors).includes("LWC1083"));
  });

  it("reports an unfinished expression the compiler only finds once another in its element is repaired", () => {
    const content = "<template><p title={settings.}>{title.}</p></template>";
    assert.deepEqual(codes(compiler.parse(content, 62).errors), ["LWC1083"], "the compiler stops at the first");
    const result = repair(content, 62);
    assert.deepEqual(
      result.errors.map(({ location }) => content.slice(location?.start, (location?.start ?? 0) + (location?.length ?? 0))),
      ["title={settings.}", "{title.}"],
    );
    assert.equal(result.source, "<template><p title={settings} >{title }</p></template>");
  });

  it("drops the errors that only follow from the compiler dropping an unfinished expression's element", () => {
    const content = "<template><template lwc:if={settings.}><p></p></template><template lwc:else><p></p></template></template>";
    assert.deepEqual(codes(compiler.parse(content, 62).errors), ["LWC1083", "LWC1165"], "lwc:else without its lwc:if");
    assert.deepEqual(codes(repair(content, 62).errors), ["LWC1083"]);
  });

  it("reports a run of text once when it has an expression it can't repair, after repairing the others", () => {
    const content = "<template><p>{settings.} {settings..}</p></template>";
    const result = repair(content, 66);
    assert.equal(result.source, "<template><p>{settings } {settings..}</p></template>");
    assert.deepEqual(codes(result.errors), ["LWC1083"]);
    assert.match(result.errors[0]!.message, /\{settings\.\.\}/, "the error is the one the compiler still has");
  });

  describe("leaves what it can't repair as the compiler leaves it", () => {
    const UNHANDLED: [name: string, content: string, apiVersion: number][] = [
      ["a complex expression below complex expressions' version", "<template><p>{title + }</p></template>", 62],
      ["a call below complex expressions' version", "<template><p>{format(}</p></template>", 62],
      ["an unquoted complex expression, which needs quotes", "<template><p title={format(}></p></template>", 66],
      ["a dot after a dot", "<template><p>{settings..}</p></template>", 66],
      ["a string that doesn't end", "<template><p>{format('a}</p></template>", 66],
      ["a bracket closed by the wrong one", "<template><p>{format(a]}</p></template>", 66],
      ["an operator that needs no operand after it, which isn't what's unfinished", "<template><p>{title++}</p></template>", 66],
    ];
    for (const [name, content, apiVersion] of UNHANDLED) {
      it(`${name} (API ${apiVersion})`, () => {
        const result = repair(content, apiVersion);
        assert.equal(result.source, content);
        assert.equal(result.repairs.size, 0);
        assert.deepEqual(result.parsed, compiler.parse(content, apiVersion));
        assert.deepEqual(result.errors, result.parsed.errors);
      });
    }

    it("empty braces in text below complex expressions' version, which are text (API 62)", () => {
      const content = "<template><p>{}</p></template>";
      const result = repair(content, 62);
      assert.equal(result.source, content);
      assert.deepEqual(result.errors, []);
    });
  });
});
