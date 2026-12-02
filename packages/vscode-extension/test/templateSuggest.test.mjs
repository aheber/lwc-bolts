// Unit tests for when the extension asks for suggestions in LWC templates (`npm run build` first).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isLwcTemplate, mayStartOperand, startsOperand } from "../dist/templateSuggest.js";

describe("isLwcTemplate", () => {
  it("is an .html file in an lwc folder's bundle, or its subfolders", () => {
    assert.ok(isLwcTemplate("/p/force-app/main/default/lwc/orders/orders.html", "html"));
    assert.ok(isLwcTemplate("/p/force-app/main/default/lwc/orders/templates/compact.html", "html"));
    assert.ok(isLwcTemplate("C:\\p\\force-app\\main\\default\\lwc\\orders\\orders.html", "html"));
  });

  it("isn't another file, or an .html file outside a bundle", () => {
    assert.ok(!isLwcTemplate("/p/force-app/main/default/lwc/orders/orders.js", "javascript"));
    assert.ok(!isLwcTemplate("/p/force-app/main/default/lwc/index.html", "html"));
    assert.ok(!isLwcTemplate("/p/site/index.html", "html"));
    assert.ok(!isLwcTemplate("/p/force-app/main/default/lwc/orders/orders.html", "plaintext"));
  });
});

describe("mayStartOperand", () => {
  it("is what's typed that can start one, as VS Code auto-closes it or not", () => {
    for (const text of ["{", "{}", "(", "()", "[", "[]", ",", "!", " "]) {
      assert.ok(mayStartOperand(text), text);
    }
    for (const text of ["a", ".", "}", "  ", "{title}", "\n"]) {
      assert.ok(!mayStartOperand(text), JSON.stringify(text));
    }
  });
});

describe("startsOperand", () => {
  // `before` is the template up to the cursor, ending with what was typed
  const STARTS = [
    ["an attribute's {", "<template><lightning-input value={"],
    ["text's {", "<template><p>{"],
    ["a quoted attribute's {", '<template><p title="{'],
    ["a call's (", "<template><p>{format("],
    ["an index's [", "<template><p>{rows["],
    ["a ,", "<template><p>{format(title,"],
    ["a !", "<template><p>{!"],
    ["a space after a binary operator", "<template><p>{title + "],
    ["a space after ??", "<template><p>{title ?? "],
    ["a space after a conditional's ?", "<template><p>{hidden ? "],
    ["a space after a conditional's :", "<template><p>{hidden ? title : "],
    ["a space after =>", '<template><button onclick="{(event) => '],
    ["a space after a ,", "<template><p>{format(title, "],
    ["a space after the {", "<template><p>{ "],
    ["a space after an operator and spaces", "<template><p>{title +  "],
    ["an expression across lines", "<template><p>{\n    format("],
  ];
  for (const [name, before] of STARTS) {
    it(`starts at ${name}`, () => assert.ok(startsOperand(before)));
  }

  const DOESNT = [
    ["a space after a name", "<template><p>{title "],
    ["a space in text", "<template><p>Hello "],
    ["a space after an expression", "<template><p>{title} + "],
    ["a ( in text", "<template><p>Total ("],
    ["a ( after an expression", "<template><p>{title} ("],
    ["a { in a comment", "<template><!-- {"],
    ["a , in an attribute's text", '<template><p title="a,'],
    ["nothing", ""],
  ];
  for (const [name, before] of DOESNT) {
    it(`doesn't start at ${name}`, () => assert.ok(!startsOperand(before)));
  }
});
