// End-to-end: completions in templates being edited, from TypeScript 7.1's language server, as an editor
// asks for them. The language server maps the cursor into the virtual code itself, and only completes
// through a span copied verbatim, so this is what shows whether a template position completes at all.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { fixturesDir, installContentMapperFromSource } from "./fixtures.ts";

const require = createRequire(import.meta.url);
/** The native TypeScript 7 executable, as `bin/tsc` finds it (see the extension's autoImport.lsp.test.mjs). */
const { default: getExePath } = (await import(
  pathToFileURL(path.join(path.dirname(require.resolve("typescript/package.json")), "lib/getExePath.js")).href
)) as { default: () => string };

interface Message {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message: string };
}

/** A minimal LSP client for `tsc --lsp --stdio`. */
class Server {
  readonly #child: ChildProcess;
  readonly #pending = new Map<number, (message: Message) => void>();
  #buffer = Buffer.alloc(0);
  #nextId = 0;

  constructor(cwd: string) {
    this.#child = spawn(getExePath(), ["--lsp", "--stdio"], { cwd, stdio: ["pipe", "pipe", "ignore"] });
    const kill = () => this.#child.kill("SIGKILL");
    process.once("exit", kill);
    this.#child.once("exit", () => process.off("exit", kill));
    this.#child.stdin!.on("error", () => {});
    this.#child.stdout!.on("data", (chunk: Buffer) => this.#read(chunk));
  }

  #write(message: Message): void {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
    this.#child.stdin!.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.#child.stdin!.write(body);
  }

  #read(chunk: Buffer): void {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    for (;;) {
      const headerEnd = this.#buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const length = Number(/Content-Length: (\d+)/i.exec(this.#buffer.subarray(0, headerEnd).toString())![1]);
      if (this.#buffer.length < headerEnd + 4 + length) return;
      const message = JSON.parse(this.#buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString()) as Message;
      this.#buffer = this.#buffer.subarray(headerEnd + 4 + length);
      if (message.id !== undefined && message.method === undefined) {
        this.#pending.get(message.id)?.(message);
      } else if (message.id !== undefined) {
        // server-to-client requests, such as workspace/configuration
        const { items = [] } = (message.params ?? {}) as { items?: unknown[] };
        const result = message.method === "workspace/configuration" ? items.map(() => null) : null;
        this.#write({ id: message.id, result });
      }
    }
  }

  request<T>(method: string, params?: unknown): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = ++this.#nextId;
      this.#pending.set(id, (message) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result as T)));
      this.#write({ id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.#write({ method, params });
  }

  async stop(): Promise<void> {
    await Promise.race([this.request("shutdown").catch(() => {}), new Promise((resolve) => setTimeout(resolve, 2000).unref())]);
    this.notify("exit", undefined);
    if (this.#child.exitCode === null && this.#child.signalCode === null) {
      await Promise.race([
        new Promise((resolve) => this.#child.once("exit", resolve)),
        new Promise((resolve) => setTimeout(resolve, 2000).unref()),
      ]);
      this.#child.kill("SIGKILL");
    }
  }
}

interface CompletionItem {
  label: string;
}

const COMPONENT = `export default class Orders {
  /** @type {{ additionalSOQL: string, enableCursors: boolean }} */
  configuration = { additionalSOQL: "", enableCursors: false };
  /** @type {{ id: string, name: string }[]} */
  rows = [];
  title = "Orders";
  handleClick() {}
}
`;
const MEMBERS = ["configuration", "handleClick", "rows", "title"];
const meta = (apiVersion: string) => `<?xml version="1.0" encoding="UTF-8"?>
<LightningComponentBundle xmlns="http://soap.sforce.com/2006/04/metadata">
    <apiVersion>${apiVersion}</apiVersion>
    <isExposed>false</isExposed>
</LightningComponentBundle>
`;
/** The bundles, by name: one below complex expressions' API version, and one at it. */
const BUNDLES = { orders: "62.0", modern: "66.0" } as const;

describe("completions in templates being edited, from TypeScript 7.1's language server", () => {
  let dir: string;
  let server: Server;
  const versions = new Map<string, number>();

  before(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "lwc-bolts-lsp-")));
    cpSync(path.join(fixturesDir, "example-project"), dir, {
      recursive: true,
      filter: (source) => !["node_modules", ".sfdx"].includes(path.basename(source)),
    });
    installContentMapperFromSource(dir);
    const files: Record<string, string> = {
      "tsconfig.json": JSON.stringify({
        compilerOptions: { noEmit: true, strict: true, skipLibCheck: true, allowJs: true, checkJs: true, types: [] },
        include: ["types", "force-app/components"],
        contentMappers: [{ package: "@lwc-bolts/typescript-content-mapper", extensions: [".cls", ".xml", ".html"] }],
      }),
      "types/lwc.d.ts": 'declare module "lwc" {}\n',
    };
    for (const [name, apiVersion] of Object.entries(BUNDLES)) {
      files[`force-app/components/lwc/${name}/${name}.js`] = COMPONENT;
      files[`force-app/components/lwc/${name}/${name}.js-meta.xml`] = meta(apiVersion);
      files[`force-app/components/lwc/${name}/${name}.html`] = "<template></template>\n";
    }
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), content);
    }
    server = new Server(dir);
    await server.request("initialize", {
      processId: process.pid,
      rootUri: pathToFileURL(dir).href,
      capabilities: { textDocument: { completion: { completionItem: { snippetSupport: false } }, diagnostic: {} } },
      initializationOptions: { runExternalCode: true },
    });
    server.notify("initialized", {});
  });

  after(async () => {
    await server?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Opens (or changes) a bundle's template to `template` without its `|`, returning its URI and the `|`'s position. */
  const edit = (bundle: keyof typeof BUNDLES, template: string) => {
    const uri = pathToFileURL(path.join(dir, `force-app/components/lwc/${bundle}/${bundle}.html`)).href;
    const text = template.replace("|", "");
    const version = (versions.get(uri) ?? 0) + 1;
    versions.set(uri, version);
    server.notify(
      version === 1 ? "textDocument/didOpen" : "textDocument/didChange",
      version === 1
        ? { textDocument: { uri, languageId: "html", version, text } }
        : { textDocument: { uri, version }, contentChanges: [{ text }] },
    );
    const lines = template.slice(0, template.indexOf("|")).split("\n");
    return { uri, position: { line: lines.length - 1, character: lines.at(-1)!.length } };
  };

  /**
   * The labels TypeScript completes at the `|` in a template, as an editor asks for them: invoked (as
   * with ctrl+space), or when `triggerCharacter`, one of the server's trigger characters, is typed.
   */
  const complete = async (bundle: keyof typeof BUNDLES, template: string, triggerCharacter?: string) => {
    const { uri, position } = edit(bundle, template);
    const result = await server.request<CompletionItem[] | { items: CompletionItem[] } | null>("textDocument/completion", {
      textDocument: { uri },
      position,
      context: triggerCharacter === undefined ? { triggerKind: 1 } : { triggerKind: 2, triggerCharacter },
    });
    const items = result === null ? [] : Array.isArray(result) ? result : result.items;
    return { uri, labels: items.map((item) => item.label) };
  };

  /** The codes of the template's errors, without hints (such as an unused parameter). */
  const diagnostics = async (uri: string) =>
    (await server.request<{ items: { code: number; severity?: number }[] }>("textDocument/diagnostic", { textDocument: { uri } })).items
      .filter(({ severity }) => severity === 1)
      .map(({ code }) => code);

  const CASES: [name: string, bundle: keyof typeof BUNDLES, template: string, labels: string[]][] = [
    ["a finished expression, for comparison", "orders", "<template>\n    <p title={ti|tle}></p>\n</template>\n", MEMBERS],
    [
      "an unfinished member access in an attribute",
      "orders",
      "<template>\n    <p title={configuration.|}></p>\n</template>\n",
      ["additionalSOQL", "enableCursors"],
    ],
    [
      "an unfinished member access in text",
      "orders",
      "<template>\n    <p>{configuration.|}</p>\n</template>\n",
      ["additionalSOQL", "enableCursors"],
    ],
    [
      "an unfinished optional member access",
      "orders",
      "<template>\n    <p>{configuration?.|}</p>\n</template>\n",
      ["additionalSOQL", "enableCursors"],
    ],
    [
      "a base component's empty attribute",
      "orders",
      "<template>\n    <lightning-input value={|}></lightning-input>\n</template>\n",
      MEMBERS,
    ],
    ["an element's empty attribute", "orders", "<template>\n    <p title={|}></p>\n</template>\n", MEMBERS],
    ["empty braces in text, with a space", "orders", "<template>\n    <p>{ |}</p>\n</template>\n", MEMBERS],
    ["empty braces in text", "modern", "<template>\n    <p>{|}</p>\n</template>\n", MEMBERS],
    ["an operand after an operator and a space", "modern", "<template>\n    <p>{title + |}</p>\n</template>\n", MEMBERS],
    ["an operand right after an operator", "modern", "<template>\n    <p>{title +|}</p>\n</template>\n", MEMBERS],
    ["an argument of an unclosed call", "modern", "<template>\n    <p>{title.slice(|}</p>\n</template>\n", MEMBERS],
    ["an argument after a comma", "modern", "<template>\n    <p>{title.slice(0, |}</p>\n</template>\n", MEMBERS],
    ["an argument being typed in an unclosed call", "modern", "<template>\n    <p>{title.slice(ti|}</p>\n</template>\n", MEMBERS],
    ["an unclosed index", "modern", "<template>\n    <p>{rows[|}</p>\n</template>\n", MEMBERS],
    ["a conditional's branch", "modern", "<template>\n    <p>{title ? |}</p>\n</template>\n", MEMBERS],
    ["after ??", "modern", "<template>\n    <p>{title ?? |}</p>\n</template>\n", MEMBERS],
    ["a quoted attribute", "modern", '<template>\n    <p title="{title ?? |}"></p>\n</template>\n', MEMBERS],
    ["an arrow function's body", "modern", '<template>\n    <button onclick="{(event) => |}"></button>\n</template>\n', MEMBERS],
  ];
  for (const [name, bundle, template, expected] of CASES) {
    it(`completes in ${name}`, async () => {
      const { uri, labels } = await complete(bundle, template);
      for (const label of expected) {
        assert.ok(labels.includes(label), `${label} in ${labels.length} labels: ${labels.slice(0, 20).join(", ")}`);
      }
      assert.ok(!labels.some((label) => label.includes("__lwcUnfinished")), "never the made-up name");
      // only the compiler's error (LWC1083, the mapper's 1002), or none for {} in an attribute, which it
      // takes as text, and a name being typed that the component doesn't have
      const codes = await diagnostics(uri);
      assert.ok(
        codes.every((code) => code === 1002 || (code === 2339 && template.includes("ti|"))),
        `diagnostics ${codes.join(", ")}`,
      );
    });
  }

  it("completes when . is typed, in an attribute and in text, as the editor asks by itself", async () => {
    for (const template of [
      "<template>\n    <p title={configuration.|}></p>\n</template>\n",
      "<template>\n    <p>{configuration.|}</p>\n</template>\n",
    ]) {
      const { labels } = await complete("modern", template, ".");
      assert.deepEqual(labels.sort(), ["additionalSOQL", "enableCursors"], template);
    }
  });

  it("doesn't complete when a space is typed, which the VS Code extension asks for instead", async () => {
    // TypeScript takes a space as a trigger in other places (such as after `import`), not after an
    // operator, so the extension asks as if invoked there (see its templateSuggest.ts)
    const { labels } = await complete("modern", "<template>\n    <p>{title + |}</p>\n</template>\n", " ");
    assert.deepEqual(labels, []);
  });
});
