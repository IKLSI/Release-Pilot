import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { stripVTControlCharacters } from "node:util";

const CLI = join(import.meta.dirname, "index.js");
const PACKAGE =
  '{\n    "scripts": { "version": "1.2.3" },\n    "files": ["a", "b"],\n    "version": "1.2.3"\n}';
const CS =
  '\uFEFFclass App\r\n{\r\n    public const string Version = "1.2.3";\r\n}\r\n';
const CONFIG = JSON.stringify({
  jsonFiles: [{ path: "package.json", key: "version" }],
  csFiles: [{ path: "App.cs", variable: "Version" }],
});
const PUSH_FAILURE =
  /git push a échoué[\s\S]*Pour réessayer : git push --atomic origin HEAD:refs\/heads\/main refs\/tags\/1\.2\.4/;
const FAKE_TERMINAL =
  "data:text/javascript,process.stdin.isTTY=true;process.stdin.setRawMode=()=>process.stdin";
const UP = "\x1b[A";
const DOWN = "\x1b[B";
const ENTER = "\r";
const BACKSPACE = "\x7f";
const ESCAPE = "\x1b";
const CTRL_C = "\x03";
const INTERACTION_TIMEOUT_MS = 15_000;

let root;
let project;

const git = (...args) =>
  execFileSync("git", args, {
    cwd: project,
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
const read = (path) => readFileSync(join(project, path), "utf8");
const write = (path, text) => writeFileSync(join(project, path), text);
const run = (...args) =>
  spawnSync(process.execPath, [CLI, ...args], {
    cwd: project,
    encoding: "utf8",
  });

function commitAll() {
  git("add", ".");
  git("commit", "-m", "test");
}

function interact(steps, ...args) {
  const child = spawn(
    process.execPath,
    ["--import", FAKE_TERMINAL, CLI, ...args],
    {
      cwd: project,
      timeout: INTERACTION_TIMEOUT_MS,
    },
  );
  const remainingSteps = [...steps];
  let output = "";
  let unread = "";
  const handleOutput = (chunk) => {
    output += chunk;
    unread += chunk;
    if (!remainingSteps.length || !unread.includes(remainingSteps[0][0]))
      return;
    const [[, input]] = remainingSteps.splice(0, 1);
    unread = "";
    child.stdin.write(input);
  };

  child.stdout.setEncoding("utf8").on("data", handleOutput);
  child.stderr.setEncoding("utf8").on("data", handleOutput);
  return new Promise((resolve) =>
    child.on("close", (status) => resolve({ status, output })),
  );
}

function assertFailure(result, message) {
  assert.equal(result.status, 1);
  assert.match(result.stderr, message);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "release-pilot-"));
  project = join(root, "project");

  execFileSync("git", ["init", "-b", "main", project], { stdio: "pipe" });
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("config", "core.autocrlf", "false");
  git("config", "commit.gpgsign", "false");
  git("config", "remote.origin.url", join(root, "inexistant"));
  git("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
  git("config", "branch.main.remote", "origin");
  git("config", "branch.main.merge", "refs/heads/main");

  write("package.json", PACKAGE);
  write("App.cs", CS);
  write("release-pilot.config.json", CONFIG);
  commitAll();
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

for (const [type, expected] of Object.entries({
  patch: "1.2.4",
  minor: "1.3.0",
  major: "2.0.0",
  "7.8.9": "7.8.9",
})) {
  test(`${type} produit ${expected}`, () => {
    const result = run(type, "--dry-run");
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(expected));
    assert.equal(git("status", "--porcelain"), "");
  });
}

test("crée le commit et le tag en préservant le formatage, même si le push échoue", () => {
  assertFailure(run("patch", "--yes"), PUSH_FAILURE);
  assert.equal(
    read("package.json"),
    PACKAGE.replace(/1\.2\.3"\n}$/, '1.2.4"\n}'),
  );
  assert.equal(read("App.cs"), CS.replace("1.2.3", "1.2.4"));
  assert.equal(git("log", "-1", "--format=%s"), "🏷️ Release 1.2.4");
  assert.equal(git("rev-parse", "1.2.4"), git("rev-parse", "HEAD"));
  assert.equal(git("status", "--porcelain"), "");
});

for (const [name, keys, expected] of [
  ["valide le premier choix", ENTER, "1.2.4"],
  ["descend avec la flèche bas", DOWN + DOWN + ENTER, "2.0.0"],
  ["boucle avec les flèches", UP + UP + UP + ENTER, "1.3.0"],
]) {
  test(`menu : ${name}`, async () => {
    const { status, output } = await interact([["Échap", keys]], "--dry-run");
    assert.equal(status, 0, output);
    assert.match(
      output,
      new RegExp(`Nouvelle version : .*${RegExp(expected).source}`),
    );
  });
}

test("menu : saisit une version sur la ligne", async () => {
  const keys = `${UP}abc7.8.99${BACKSPACE}${ENTER}`;
  const { status, output } = await interact([["Échap", keys]], "--dry-run");
  assert.equal(status, 0, output);

  const text = stripVTControlCharacters(output);
  const lines = text.split("\n");
  const customRow = lines.find((line) => line.startsWith("❯ Autre version…"));
  const majorRow = lines.find((line) => line.includes("Version majeure"));
  const versionColumn = majorRow.indexOf("2.0.0");
  assert.equal(customRow.indexOf("1.2.5"), versionColumn);
  assert.ok(output.includes(`\x1b[${versionColumn + 1}G\x1b[5 q\x1b[?25h`));
  assert.match(text, /Nouvelle version : 7\.8\.9\n/);
});

test("menu : signale une saisie vide ou incomplète puis accepte la correction", async () => {
  const steps = [
    ["Échap", UP + ENTER],
    ["Format attendu", `1.3${ENTER}`],
    ["Format attendu", `.0${ENTER}`],
  ];
  const { status, output } = await interact(steps, "--dry-run");
  assert.equal(status, 0, output);
  assert.match(output, /Format attendu : a\.b\.c, par exemple 1\.2\.5/);
  assert.match(output, /Nouvelle version : .*1\.3\.0/);
});

for (const [name, key] of [
  ["Échap", ESCAPE],
  ["Ctrl+C", CTRL_C],
]) {
  test(`menu : ${name} annule`, async () => {
    const { status, output } = await interact([["Échap", key]]);
    assert.equal(status, 130, output);
    assert.ok(output.includes("\x1b[?25h"));
    assert.equal(git("status", "--porcelain"), "");
  });
}

test("confirmation : « n » annule", async () => {
  const { status } = await interact([
    ["Échap", ENTER],
    ["Publier", "n\n"],
  ]);
  assert.equal(status, 130);
  assert.equal(git("tag"), "");
});

test("confirmation : Entrée accepte", async () => {
  const { output } = await interact([
    ["Échap", ENTER],
    ["Publier", "\n"],
  ]);
  assert.match(output, PUSH_FAILURE);
  assert.equal(git("tag"), "1.2.4");
});

test("met à jour une clé imbriquée et plusieurs clés du même fichier", () => {
  write(
    "release-pilot.config.json",
    JSON.stringify({
      jsonFiles: [
        { path: "package.json", key: "version" },
        { path: "package.json", key: "scripts.version" },
      ],
    }),
  );
  commitAll();
  assertFailure(run("patch", "--yes"), PUSH_FAILURE);
  assert.equal(read("package.json"), PACKAGE.replaceAll("1.2.3", "1.2.4"));
});

test("utilise package.json sans fichier de configuration", () => {
  git("rm", "release-pilot.config.json");
  git("commit", "-m", "test");
  assertFailure(run("patch", "--yes"), PUSH_FAILURE);
  assert.equal(JSON.parse(read("package.json")).version, "1.2.4");
  assert.equal(read("App.cs"), CS);
});

test("refuse un répertoire Git non propre", () => {
  write("nouveau.txt", "");
  assertFailure(run("patch", "--yes"), /pas propre/);
});

test("refuse des versions différentes", () => {
  write("App.cs", CS.replace("1.2.3", "1.2.9"));
  commitAll();
  assertFailure(run("patch", "--yes"), /pas tous la même version/);
});

for (const tag of ["1.2.3", "v1.2.3"]) {
  test(`affiche le nombre de commits depuis le tag ${tag}`, () => {
    git("tag", tag);
    git("commit", "--allow-empty", "-m", "un");
    assert.match(run("patch", "--dry-run").stdout, /1 commit à publier/);
    git("commit", "--allow-empty", "-m", "deux");
    assert.match(run("patch", "--dry-run").stdout, /2 commits à publier/);
  });
}

for (const tag of ["1.2.4", "v1.2.4"]) {
  test(`refuse le tag existant ${tag}`, () => {
    git("tag", tag);
    assertFailure(
      run("patch", "--yes"),
      new RegExp(`Le tag ${RegExp.escape(tag)} existe déjà`),
    );
    assert.equal(git("status", "--porcelain"), "");
    assert.equal(read("package.json"), PACKAGE);
  });
}

test("refuse une version inférieure", () => {
  assertFailure(run("1.1.9", "--yes"), /inférieure à la version actuelle/);
  assert.equal(read("package.json"), PACKAGE);
  assert.equal(git("tag"), "");
});

test("compare les versions numériquement", () => {
  write("package.json", PACKAGE.replaceAll("1.2.3", "1.9.0"));
  write("App.cs", CS.replace("1.2.3", "1.9.0"));
  commitAll();
  const result = run("1.10.0", "--dry-run");
  assert.equal(result.status, 0, result.stderr);
});

test("pousse la branche et le tag vers le dépôt distant", () => {
  const remote = join(root, "distant.git");
  execFileSync("git", ["init", "--bare", "-b", "main", remote], {
    stdio: "pipe",
  });
  git("config", "remote.origin.url", remote);

  const result = run("patch", "--yes");

  assert.equal(result.status, 0, result.stderr);
  const head = git("rev-parse", "HEAD");
  assert.equal(git("--git-dir", remote, "rev-parse", "main"), head);
  assert.equal(git("--git-dir", remote, "rev-parse", "1.2.4"), head);
});

test("refuse l'ancien format de version", () => {
  write("package.json", '{ "version": "1.2.3-s4-r5" }');
  git("rm", "-q", "release-pilot.config.json");
  commitAll();
  assertFailure(run("patch", "--yes"), /Version actuelle invalide/);
});

test("refuse une version invalide", () =>
  assertFailure(run("1.2.3-s1-r1", "--yes"), /Choix invalide/));

test("refuse de demander une confirmation hors terminal", () =>
  assertFailure(run("patch"), /non interactif/));

test("restaure les fichiers si le commit échoue", () => {
  writeFileSync(join(project, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", {
    mode: 0o755,
  });
  assertFailure(run("patch", "--yes"), /restaurés/);
  assert.equal(read("package.json"), PACKAGE);
  assert.equal(git("status", "--porcelain"), "");
});
