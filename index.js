#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual, parseArgs, styleText } from "node:util";
import { cancel, confirm, selectVersion } from "./menu.js";

const CONFIG_FILE = "release-pilot.config.json";

const DEFAULT_CONFIG = {
  jsonFiles: [{ path: "package.json", key: "version" }],
};

const BYTE_ORDER_MARK = /^\uFEFF/;
const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;
const describeFormat = (example) => `a.b.c, par exemple ${example}`;
const VERSION_FORMAT = describeFormat("1.4.2");

const INCREMENTS = {
  patch: {
    label: "Correctif",
    next: ([major, minor, patch]) => [major, minor, patch + 1],
  },
  minor: {
    label: "Fonctionnalité",
    next: ([major, minor]) => [major, minor + 1, 0],
  },
  major: { label: "Version majeure", next: ([major]) => [major + 1, 0, 0] },
};

const TYPES = Object.keys(INCREMENTS).join(", ");
const HELP = `Usage : release-pilot [type | version] [options]

Types : ${TYPES}
Version : ${VERSION_FORMAT}
Sans argument, un menu interactif s'affiche.

Options :
  -y, --yes      Ne pas demander de confirmation
  -n, --dry-run  Afficher la nouvelle version sans rien modifier
  -h, --help     Afficher cette aide`;

function resolveVersion(current, choice) {
  if (Object.hasOwn(INCREMENTS, choice)) {
    const numbers = VERSION_PATTERN.exec(current).slice(1).map(Number);
    return INCREMENTS[choice].next(numbers).join(".");
  }

  if (!VERSION_PATTERN.test(choice)) {
    throw new Error(
      `Choix invalide : ${choice} (types : ${TYPES} ; version : ${VERSION_FORMAT})`,
    );
  }

  return choice;
}

function git(...args) {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      stdio: "pipe",
    }).trimEnd();
  } catch (error) {
    const reason = error.stderr || error.stdout || error.message;
    throw new Error(`git ${args[0]} a échoué : ${reason.trim()}`);
  }
}

function parseJson(text, path) {
  try {
    return JSON.parse(text.replace(BYTE_ORDER_MARK, ""));
  } catch {
    throw new Error(`JSON invalide : ${path}`);
  }
}

function jsonTarget({ path, key }) {
  if (!path || !key) {
    throw new Error("Chaque jsonFile doit avoir « path » et « key »");
  }

  const segments = key.split(".");
  const lastSegment = segments.at(-1);
  const property = RegExp.escape(JSON.stringify(lastSegment));
  const pattern = new RegExp(
    `(${property}\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`,
    "g",
  );
  const parentOf = (json) =>
    segments.slice(0, -1).reduce((node, segment) => node?.[segment], json);

  return {
    path,
    name: key,
    read: (text) => parentOf(parseJson(text, path))?.[lastSegment],
    write(text, version) {
      const expected = parseJson(text, path);
      parentOf(expected)[lastSegment] = version;

      for (const match of text.matchAll(pattern)) {
        const [matchedText, declaration] = match;
        const before = text.slice(0, match.index);
        const after = text.slice(match.index + matchedText.length);
        const candidate = `${before}${declaration}"${version}"${after}`;
        if (isDeepStrictEqual(parseJson(candidate, path), expected)) {
          return candidate;
        }
      }

      throw new Error(`Impossible de mettre à jour « ${key} » dans ${path}`);
    },
  };
}

function csTarget({ path, variable }) {
  if (!path || !variable) {
    throw new Error("Chaque csFile doit avoir « path » et « variable »");
  }

  const pattern = new RegExp(
    `(\\bstring\\s+${RegExp.escape(variable)}\\s*=\\s*)"([^"]*)"`,
    "g",
  );

  return {
    path,
    name: variable,
    read: (text) => [...text.matchAll(pattern)][0]?.[2],
    write: (text, version) =>
      text.replace(pattern, (_, declaration) => `${declaration}"${version}"`),
  };
}

function readFile(path) {
  if (!existsSync(path)) throw new Error(`Fichier non trouvé : ${path}`);

  return readFileSync(path, "utf8");
}

function loadTargets() {
  const config = existsSync(CONFIG_FILE)
    ? parseJson(readFile(CONFIG_FILE), CONFIG_FILE)
    : DEFAULT_CONFIG;
  const { jsonFiles = [], csFiles = [] } = config;
  const targets = [...jsonFiles.map(jsonTarget), ...csFiles.map(csTarget)];

  if (!targets.length) {
    throw new Error(`Aucun fichier à mettre à jour dans ${CONFIG_FILE}`);
  }

  return targets;
}

function readVersion({ path, name, read }, files) {
  const version = read(files.get(path));
  if (typeof version !== "string") {
    throw new Error(`Version « ${name} » non trouvée dans ${path}`);
  }

  return { version, source: `  ${version} (« ${name} » dans ${path})` };
}

function readCurrentVersion(targets, files) {
  const versions = targets.map((target) => readVersion(target, files));
  const [{ version: current }] = versions;

  if (versions.some(({ version }) => version !== current)) {
    const sources = versions.map(({ source }) => source).join("\n");
    throw new Error(
      `Les fichiers n'ont pas tous la même version :\n${sources}`,
    );
  }

  if (!VERSION_PATTERN.test(current)) {
    throw new Error(
      `Version actuelle invalide : ${current} (format attendu : ${VERSION_FORMAT})`,
    );
  }

  return current;
}

function findUpstream() {
  const branch = git("branch", "--show-current");
  if (!branch) throw new Error("Aucune branche active (HEAD détachée)");

  const format = "--format=%(upstream:remotename) %(upstream:remoteref)";
  const [remote, ref] = git(
    "for-each-ref",
    format,
    `refs/heads/${branch}`,
  ).split(" ");
  if (!remote || !ref) {
    throw new Error(`La branche ${branch} ne suit aucune branche distante`);
  }

  return { remote, ref };
}

function describePendingCommits(current) {
  const tag = [current, `v${current}`].find((name) =>
    git("tag", "--list", name),
  );
  if (!tag) return "";

  const count = Number(git("rev-list", "--count", `refs/tags/${tag}..HEAD`));
  const noun = count > 1 ? "commits" : "commit";
  return styleText("dim", ` · ${count} ${noun} à publier`);
}

function ensureCleanDirectory() {
  const status = git("status", "--porcelain");
  if (status) {
    throw new Error(
      `Le répertoire Git n'est pas propre, committez ou stashez d'abord :\n${status}`,
    );
  }
}

function ensureNewVersion(version, current) {
  if (version === current) throw new Error(`La version est déjà ${version}`);
  if (version.localeCompare(current, undefined, { numeric: true }) < 0) {
    throw new Error(
      `La version ${version} est inférieure à la version actuelle ${current}`,
    );
  }
  const [existingTag] = git("tag", "--list", version, `v${version}`).split("\n");
  if (existingTag) throw new Error(`Le tag ${existingTag} existe déjà`);
}

async function chooseVersion(current) {
  const choices = Object.entries(INCREMENTS).map(([type, { label }]) => ({
    label,
    version: resolveVersion(current, type),
  }));
  const example = resolveVersion(resolveVersion(current, "patch"), "patch");
  const version = await selectVersion({
    current,
    choices,
    example,
    formatHelp: describeFormat(example),
    isValid: (candidate) => VERSION_PATTERN.test(candidate),
  });

  return version ?? cancel();
}

function updateFiles(targets, files, version) {
  const updatedFiles = new Map(files);
  for (const { path, write } of targets) {
    updatedFiles.set(path, write(updatedFiles.get(path), version));
  }

  return updatedFiles;
}

function writeFiles(files) {
  for (const [path, text] of files) writeFileSync(path, text);
}

function commitRelease(files, updatedFiles, version) {
  try {
    writeFiles(updatedFiles);
    git("commit", "-m", `🏷️ Release ${version}`, "--", ...updatedFiles.keys());
  } catch (error) {
    writeFiles(files);
    throw new Error(`${error.message}\nLes fichiers ont été restaurés.`);
  }
}

function pushRelease({ remote, ref }, tag) {
  const args = ["push", "--atomic", remote, `HEAD:${ref}`, `refs/tags/${tag}`];

  try {
    git(...args);
  } catch (error) {
    const retry = `Pour réessayer : git ${args.join(" ")}`;
    throw new Error(
      `${error.message}\nLe commit et le tag existent en local. ${retry}`,
    );
  }
}

function parseArguments() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      yes: { type: "boolean", short: "y" },
      "dry-run": { type: "boolean", short: "n" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (positionals.length > 1) {
    throw new Error("Un seul type ou une seule version attendu");
  }

  const [choice] = positionals;
  return {
    choice,
    isConfirmed: values.yes,
    isDryRun: values["dry-run"],
    needsHelp: values.help,
  };
}

async function release({ choice, isConfirmed, isDryRun }) {
  const targets = loadTargets();
  const files = new Map(targets.map(({ path }) => [path, readFile(path)]));
  const current = readCurrentVersion(targets, files);
  ensureCleanDirectory();
  const upstream = findUpstream();

  const title = styleText("bold", `Version actuelle : ${current}`);
  console.log(`\n${title}${describePendingCommits(current)}\n`);

  const version = choice
    ? resolveVersion(current, choice)
    : await chooseVersion(current);
  ensureNewVersion(version, current);
  const updatedFiles = updateFiles(targets, files, version);

  console.log(`Nouvelle version : ${styleText("green", version)}`);
  console.log(`Fichiers         : ${[...files.keys()].join(", ")}`);

  if (isDryRun) return console.log("\nSimulation : rien n'a été modifié");
  if (!isConfirmed && !(await confirm("\nPublier ?"))) return cancel();

  commitRelease(files, updatedFiles, version);
  git("tag", version);
  pushRelease(upstream, version);
  console.log(styleText("green", `\n✔ Version ${version} publiée`));
}

async function main() {
  const { needsHelp, ...options } = parseArguments();
  if (needsHelp) return console.log(HELP);

  await release(options);
}

main().catch((error) => {
  console.error(styleText("red", `Erreur : ${error.message}`));
  process.exitCode = 1;
});
