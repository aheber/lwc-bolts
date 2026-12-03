// Keeps the repo's own packages' dependencies on each other in step with their versions.
//
// Each package.json in the repo (the workspaces, other packages, and the test fixtures) is a project. The
// ones with a name and version are the repo's packages, and their versions are the truth: bump one by
// hand, then run this.
//
// A package is never at a lower version than the highest of the sibling packages it ships with (its
// dependencies, peerDependencies and optionalDependencies; devDependencies don't ship, and two packages
// can be each other's), and is bumped to that version, which can bump the packages depending on it in turn.
//
// For every project that depends on one of them directly, the range must name its version (`^1.0.2` for
// 1.0.2; the `^`, `~` or exact prefix is kept). Ranges that aren't a plain version, such as `file:` or
// `workspace:` ones, are left alone.
//
// Lock files are checked, never edited: a package-lock.json records each local package it installs (a
// workspace's `packages/<name>`, a `file:` link's `../packages/<name>`) with that package's version and
// dependency ranges, and its root project's ranges. When those differ from the package.json files,
// `npm install` in the lock file's folder brings it up to date, which this offers to run.
//
// project-setup's KNOWN_VERSIONS, the versions it recommends installing, is checked too, never edited:
// its entries for the repo's own packages must name their current versions.
//
// It prints only problems (❌), and what --write fixed (🔧), or one ✅ line when there are none. -v
// (--verbose) also prints the versions and which checks passed; -vv each relationship that passed.
//
//   node scripts/versions.mts            check, and exit 1 when anything is out of date
//   node scripts/versions.mts --write    bump versions and update ranges, then offer npm install where locks are out of date
//   node scripts/versions.mts --write --install   ... and run npm install without asking
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface, type Interface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import { compareVersions, KNOWN_VERSIONS } from "../packages/project-setup/src/packages.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const KNOWN_VERSIONS_FILE = "packages/project-setup/src/packages.ts";
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;
type DependencyField = (typeof DEPENDENCY_FIELDS)[number];
/** The dependencies a package ships with, whose versions it mustn't be behind. */
const SHIPPED_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"] as const satisfies readonly DependencyField[];
type Dependencies = Partial<Record<DependencyField, Record<string, string>>>;

interface Manifest extends Dependencies {
  name?: string;
  version?: string;
}

interface Project {
  /** The folder, relative to the root ("" for the root). */
  readonly dir: string;
  readonly file: string;
  readonly text: string;
  manifest: Manifest;
}

/** A range that names a version: an optional `^`, `~` or `=` and the version. */
const PLAIN_RANGE = /^([\^~=]?)v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?)$/;

const USAGE = "node scripts/versions.mts [--write [--install]] [-v | -vv]";
const argv = process.argv.slice(2);
/** 0 prints problems only; 1 (-v) which checks passed; 2 (-vv) each relationship that passed. */
let verbosity = 0;
for (const arg of argv) {
  if (arg === "--verbose" || arg === "-v") {
    verbosity++;
  } else if (arg === "-vv") {
    verbosity += 2;
  } else if (!["--write", "--install", "--help", "-h"].includes(arg)) {
    fail(`Unknown option ${arg}. Usage: ${USAGE}`);
  }
}
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
const write = argv.includes("--write");
const installWithoutAsking = argv.includes("--install");
if (installWithoutAsking && !write) {
  fail("--install needs --write.");
}

function fail(message: string): never {
  console.error(`❌ ${message}`);
  process.exit(2);
}

/** Problems found and not fixed; any makes the exit code 1. */
let problems = 0;
/** Problems --write fixed. */
let fixed = 0;

/** A problem: fixed when `isFixed`, else counted. Always printed, with its details indented under it. */
function problem(line: string, details: readonly string[] = [], isFixed = false): void {
  if (isFixed) {
    fixed++;
  } else {
    problems++;
    process.exitCode = 1;
  }
  console.log(`${isFixed ? "🔧" : "❌"} ${line}`);
  for (const detail of details) {
    console.log(`     ${detail}`);
  }
}

/** A line printed only at `level` verbosity or more. */
function verbose(level: number, line: string): void {
  if (verbosity >= level) {
    console.log(line);
  }
}

/**
 * A section's outcome when all its checks pass: one ✅ line with -v, and none with -vv, which prints each
 * check that passed (`passed`) instead.
 */
function allPassed(ok: boolean): void {
  if (ok && verbosity === 1) {
    console.log("✅ all up to date.");
  }
}

/** A check that passed, printed with -vv. */
function passed(line: string): void {
  verbose(2, `✅ ${line}`);
}

/** A section's heading, printed with -v. */
function section(title: string): void {
  verbose(1, `${firstSection ? "" : "\n"}${title}`);
  firstSection = false;
}
let firstSection = true;

function rel(file: string): string {
  return path.relative(ROOT, file).split(path.sep).join("/") || ".";
}

/** The repo's files named `name`, tracked or not, outside ignored folders such as node_modules. */
function repoFiles(name: string): string[] {
  const output = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", `*${name}`, name], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return [...new Set(output.split("\n").filter((line) => path.basename(line) === name))]
    .map((line) => path.join(ROOT, line))
    .filter((file) => existsSync(file))
    .sort();
}

function readProject(file: string): Project {
  const text = readFileSync(file, "utf8");
  return { dir: path.relative(ROOT, path.dirname(file)), file, text, manifest: JSON.parse(text) };
}

const projects = repoFiles("package.json").map(readProject);
/** The repo's packages, by name. */
const packages = new Map<string, Project & { manifest: { name: string; version: string } }>();
for (const project of projects) {
  const { name, version } = project.manifest;
  if (name === undefined || version === undefined) {
    continue;
  }
  const other = packages.get(name);
  if (other !== undefined && other.manifest.version !== version) {
    fail(`${name}: two package.json files with different versions, one is ${rel(project.file)}`);
  }
  packages.set(name, project as Project & { manifest: { name: string; version: string } });
}

// versions: each package's, raised to the highest of the siblings it ships with, until none changes

interface Bump {
  readonly from: string;
  to: string;
  /** The sibling it was raised to. */
  because: string;
}

/** The repo's packages' versions, by name, bumps included. */
const versions = new Map([...packages].map(([name, project]) => [name, project.manifest.version]));
const bumps = new Map<string, Bump>();
for (let changed = true; changed;) {
  changed = false;
  for (const [name, { manifest }] of packages) {
    for (const field of SHIPPED_FIELDS) {
      for (const sibling of Object.keys(manifest[field] ?? {})) {
        const siblingVersion = versions.get(sibling);
        if (sibling === name || siblingVersion === undefined || compareVersions(siblingVersion, versions.get(name)!) <= 0) {
          continue;
        }
        versions.set(name, siblingVersion);
        const bump = bumps.get(name);
        if (bump) {
          bump.to = siblingVersion;
          bump.because = sibling;
        } else {
          bumps.set(name, { from: manifest.version, to: siblingVersion, because: sibling });
        }
        changed = true;
      }
    }
  }
}

section("Versions:");
const width = Math.max(...[...versions.keys()].map((name) => name.length));
for (const [name, version] of [...versions].sort(([a], [b]) => a.localeCompare(b))) {
  const bump = bumps.get(name);
  verbose(1, `   ${name.padEnd(width)}  ${bump ? `${bump.from} -> ${version}` : version}`);
}
section("Versions against dependencies:");
allPassed(bumps.size === 0);
for (const [name, { file, manifest }] of packages) {
  for (const field of SHIPPED_FIELDS) {
    for (const sibling of Object.keys(manifest[field] ?? {})) {
      const siblingVersion = versions.get(sibling);
      if (sibling !== name && siblingVersion !== undefined && compareVersions(manifest.version, siblingVersion) >= 0) {
        passed(`${rel(file)}: version ${manifest.version} >= dependency ${sibling} ${siblingVersion}`);
      }
    }
  }
}
for (const [name, bump] of bumps) {
  const file = rel(packages.get(name)!.file);
  problem(
    write
      ? `${file}: version ${bump.from} -> ${bump.to}`
      : `${file}: version ${bump.from} is lower than dependency ${bump.because} ${bump.to}`,
    [],
    write,
  );
}

/** The range `spec` should be for `version`, or undefined when it isn't a plain version range, which is left alone. */
function wantedRange(spec: string, version: string): string | undefined {
  const match = PLAIN_RANGE.exec(spec);
  return match ? `${match[1]}${version}` : undefined;
}

// package.json files

interface RangeChange {
  readonly project: Project;
  readonly field: DependencyField;
  readonly name: string;
  readonly from: string;
  readonly to: string;
}

const rangeChanges: RangeChange[] = [];
const rangesPassed: string[] = [];
const skipped: string[] = [];
for (const project of projects) {
  for (const field of DEPENDENCY_FIELDS) {
    for (const [name, spec] of Object.entries(project.manifest[field] ?? {})) {
      const version = versions.get(name);
      if (version === undefined) {
        continue;
      }
      const to = wantedRange(spec, version);
      if (to === undefined) {
        if (!/^(file|link|workspace|portal):/.test(spec)) {
          skipped.push(`${rel(project.file)}: ${field}.${name} "${spec}" not checked (not a version)`);
        }
        continue;
      }
      if (to !== spec) {
        rangeChanges.push({ project, field, name, from: spec, to });
      } else {
        rangesPassed.push(`${rel(project.file)}: ${field}.${name} is ${spec}`);
      }
    }
  }
}

section("Dependency ranges:");
allPassed(rangeChanges.length === 0);
rangesPassed.forEach(passed);
for (const change of rangeChanges) {
  const entry = `${rel(change.project.file)}: ${change.field}.${change.name}`;
  problem(write ? `${entry} ${change.from} -> ${change.to}` : `${entry} is ${change.from}, expected ${change.to}`, [], write);
}
for (const message of skipped) {
  console.log(`⚠️  ${message}`);
}

// project-setup's KNOWN_VERSIONS: only the repo's own packages, as the others are published elsewhere

const known = Object.entries(KNOWN_VERSIONS).flatMap(([name, known]) => {
  const version = versions.get(name);
  return version === undefined ? [] : [{ name, known, version }];
});
const knownMismatches = known.filter((each) => each.known !== each.version);

section(`KNOWN_VERSIONS (${KNOWN_VERSIONS_FILE}):`);
allPassed(knownMismatches.length === 0);
for (const each of known.filter((entry) => entry.known === entry.version)) {
  passed(`${KNOWN_VERSIONS_FILE}: KNOWN_VERSIONS["${each.name}"] is ${each.known}`);
}
for (const { name, known, version } of knownMismatches) {
  problem(`${KNOWN_VERSIONS_FILE}: KNOWN_VERSIONS["${name}"] is ${known}, expected ${version}`);
}

if (write) {
  const bumped = [...bumps.keys()].map((name) => packages.get(name)!);
  for (const project of new Set([...bumped, ...rangeChanges.map((change) => change.project)])) {
    let text = project.text;
    const bump = project.manifest.name === undefined ? undefined : bumps.get(project.manifest.name);
    if (bump) {
      text = replaceVersion(text, project, bump);
    }
    for (const change of rangeChanges.filter((each) => each.project === project)) {
      text = replaceRange(text, change);
    }
    writeFileSync(project.file, text);
    project.manifest = JSON.parse(text);
  }
}

/** The package.json text with its version bumped, editing just that value; nothing else may change. */
function replaceVersion(text: string, project: Project, bump: Bump): string {
  const updated = text.replace(new RegExp(`("version"\\s*:\\s*)"${escape(bump.from)}"`), `$1"${bump.to}"`);
  if (!isDeepStrictEqual(JSON.parse(updated), { ...JSON.parse(text), version: bump.to })) {
    throw new Error(`${rel(project.file)}: its version wasn't found to bump`);
  }
  return updated;
}

/**
 * The package.json text with one range changed, editing just that value so the file's formatting is kept.
 * The entry is found inside its field's object, as a name can be in more than one field.
 */
function replaceRange(text: string, change: RangeChange): string {
  const field = new RegExp(`"${change.field}"\\s*:\\s*\\{`).exec(text);
  if (!field) {
    throw new Error(`${rel(change.project.file)} has no ${change.field}`);
  }
  const start = field.index + field[0].length;
  const end = text.indexOf("}", start);
  const entry = new RegExp(`("${escape(change.name)}"\\s*:\\s*)"${escape(change.from)}"`);
  const block = text.slice(start, end);
  if (!entry.test(block)) {
    throw new Error(`${rel(change.project.file)}: ${change.field}.${change.name} wasn't found to update`);
  }
  const updated = text.slice(0, start) + block.replace(entry, `$1"${change.to}"`) + text.slice(end);
  if (JSON.parse(updated)[change.field][change.name] !== change.to) {
    throw new Error(`${rel(change.project.file)}: ${change.field}.${change.name} didn't update`);
  }
  return updated;
}

function escape(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// lock files

interface LockPackage extends Dependencies {
  version?: string;
  link?: boolean;
}

/** What differs between a lock file and the package.json files it records; empty when it's up to date. */
function lockProblems(lockFile: string): string[] {
  return lockChecks(lockFile).flatMap((check) => (check.ok ? [] : [check.line]));
}

/** Each version and range a lock file records for the repo's packages, checked against their package.json. */
function lockChecks(lockFile: string): { readonly ok: boolean; readonly line: string }[] {
  const lock = JSON.parse(readFileSync(lockFile, "utf8")) as { packages?: Record<string, LockPackage> };
  const lockDir = path.dirname(lockFile);
  const checks: { ok: boolean; line: string }[] = [];
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    // installed copies and links are under node_modules; the local projects themselves aren't
    if (entry.link || key.split("/").includes("node_modules")) {
      continue;
    }
    const manifestFile = path.join(lockDir, key, "package.json");
    const project = projects.find((each) => each.file === manifestFile);
    if (project === undefined) {
      continue;
    }
    const where = key === "" ? "(root)" : key;
    const { manifest } = project;
    if (key !== "" && manifest.version !== undefined) {
      checks.push(
        entry.version === manifest.version
          ? { ok: true, line: `${where}: version is ${entry.version}` }
          : { ok: false, line: `${where}: version is ${entry.version ?? "missing"}, expected ${manifest.version}` },
      );
    }
    for (const field of DEPENDENCY_FIELDS) {
      const locked = entry[field] ?? {};
      const wanted = manifest[field] ?? {};
      for (const name of new Set([...Object.keys(locked), ...Object.keys(wanted)])) {
        if (!versions.has(name)) {
          continue;
        }
        checks.push(
          locked[name] === wanted[name]
            ? { ok: true, line: `${where}: ${field}.${name} is ${locked[name]}` }
            : { ok: false, line: `${where}: ${field}.${name} is ${locked[name] ?? "missing"}, expected ${wanted[name] ?? "none"}` },
        );
      }
    }
  }
  return checks;
}

const locks = repoFiles("package-lock.json")
  .map((file) => {
    const checks = lockChecks(file);
    return { file, dir: path.dirname(file), checks, problems: checks.flatMap((check) => (check.ok ? [] : [check.line])) };
  })
  // the root first: the other projects install the workspaces' packages through links
  .sort((a, b) => a.dir.split(path.sep).length - b.dir.split(path.sep).length || a.dir.localeCompare(b.dir));
const staleLocks = locks.filter((lock) => lock.problems.length > 0);

section("Lock files:");
allPassed(staleLocks.length === 0);
for (const lock of locks) {
  for (const check of lock.checks.filter((each) => each.ok)) {
    passed(`${rel(lock.file)}: ${check.line}`);
  }
  if (lock.problems.length === 0) {
    continue;
  } else if (!write) {
    problem(`${rel(lock.file)} is out of date:`, lock.problems);
  } else {
    // --write offers npm install below, which reports how that goes
    console.log(`📦 ${rel(lock.file)} is out of date:`);
    for (const each of lock.problems) {
      console.log(`     ${each}`);
    }
  }
}

if (!write) {
  verbose(1, "");
  if (bumps.size > 0 || rangeChanges.length > 0) {
    console.log("👉 Fix with: npm run versions:write");
  } else if (staleLocks.length > 0) {
    console.log(`👉 Fix with: npm install, in ${staleLocks.map((lock) => rel(lock.dir)).join(", ")}`);
  } else if (problems === 0) {
    console.log("✅ All versions match.");
  }
  process.exit(process.exitCode ?? 0);
}

if (staleLocks.length > 0) {
  await offerInstalls(staleLocks.map((lock) => lock.dir));
}
verbose(1, "");
if (problems === 0) {
  console.log(fixed > 0 ? "✅ All versions match now." : "✅ All versions match.");
}

/** Asks before running npm install in each folder, unless --install; without a terminal to ask in, says what to run. */
async function offerInstalls(dirs: readonly string[]): Promise<void> {
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  if (!installWithoutAsking && !interactive) {
    problem(`npm install not run in ${dirs.map(rel).join(", ")}: no terminal to ask (use --install)`);
    return;
  }
  const prompt = interactive && !installWithoutAsking ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
  try {
    for (const dir of dirs) {
      if (prompt) {
        // Ctrl+D answers no, for this folder and the rest
        const answer = await ask(prompt, `Run npm install in ${rel(dir)}? [y/N/a(ll)] `);
        if (answer === undefined) {
          console.log("");
          problem(`npm install skipped in ${dirs.slice(dirs.indexOf(dir)).map(rel).join(", ")}`);
          return;
        }
        if (answer === "a" || answer === "all") {
          prompt.close();
          return void runInstalls(dirs.slice(dirs.indexOf(dir)));
        }
        if (answer !== "y" && answer !== "yes") {
          problem(`npm install skipped in ${rel(dir)}`);
          continue;
        }
      }
      runInstalls([dir]);
    }
  } finally {
    prompt?.close();
  }
}

/** The answer, lowercase, or undefined when the input closes first (Ctrl+D). */
function ask(prompt: Interface, question: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const closed = () => resolve(undefined);
    prompt.once("close", closed);
    prompt.question(question, (text) => {
      prompt.off("close", closed);
      resolve(text.trim().toLowerCase());
    });
  });
}

function runInstalls(dirs: readonly string[]): void {
  for (const dir of dirs) {
    console.log(`📦 npm install in ${rel(dir)}`);
    const result = spawnSync("npm", ["install"], { cwd: dir, stdio: "inherit", shell: process.platform === "win32" });
    const lockFile = rel(path.join(dir, "package-lock.json"));
    if (result.status !== 0) {
      problem(`npm install failed in ${rel(dir)}`);
      continue;
    }
    const remaining = lockProblems(path.join(dir, "package-lock.json"));
    if (remaining.length > 0) {
      problem(`${lockFile} is still out of date:`, remaining);
    } else {
      problem(`${lockFile} updated`, [], true);
    }
  }
}
