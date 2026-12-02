// Suggestions as an LWC template's expressions are typed. TypeScript completes in templates (through the
// content mapper), but VS Code only asks it as you type at its trigger characters (`.`, and a few that
// don't apply), and, with quick suggestions, at a word in text: not in an attribute's value, which HTML
// takes as a string, where they're off by default. So typing `value={` or `{format(` asks for nothing,
// though TypeScript has the component's members to offer there. This asks, where an operand starts.

/** The setting that turns it off, in the `lwcBolts.templates` section. */
export const SUGGEST_SECTION = "lwcBolts.templates";
export const SUGGEST_SETTING = "suggestInExpressions";

/** What's typed that can start an operand: alone, or as VS Code auto-closes it (`{}`). */
const TYPED = new Set(["{", "{}", "(", "()", "[", "[]", ",", "!", " "]);

/** Whether an edit's inserted text is typing that can start an operand (see startsOperand). */
export function mayStartOperand(text: string): boolean {
  return TYPED.has(text);
}

/** What an operand follows, before a space: an operator, or what opens a list of them. */
const OPERATOR = /(?:[-+*/%&|^!<>=?:,{([]|\.\.\.)$/;

/** How far back from the cursor to look for the `{` of the expression it's in. */
export const LOOKBEHIND = 2000;

/** Whether a document is an LWC template: an `.html` file in an `lwc` folder's bundle, or its subfolders. */
export function isLwcTemplate(fsPath: string, languageId: string): boolean {
  return languageId === "html" && /\.html$/i.test(fsPath) && /[\\/]lwc[\\/][^\\/]+[\\/]/.test(fsPath);
}

/**
 * Whether the character just typed, the last of `before` (the template up to the cursor), starts an
 * operand of an expression: a `{` starts one, as do `(`, `[`, `,` and `!` in one, and a space after an
 * operator in one (`{title + `). Not in literal text, after an expression's `}`, or in a comment.
 */
export function startsOperand(before: string): boolean {
  const typed = before.at(-1);
  const open = before.lastIndexOf("{");
  if (typed === undefined || open === -1 || before.lastIndexOf("}") > open || before.lastIndexOf("<!--") > before.lastIndexOf("-->")) {
    return false;
  }
  if (typed === " ") {
    return OPERATOR.test(before.slice(0, -1).trimEnd());
  }
  return "{([,!".includes(typed);
}
