import { on } from "node:events";
import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";
import { styleText } from "node:util";

const CUSTOM_LABEL = "Autre version…";
const POINTER = "❯ ";
const COLUMN_GAP = 8;
const LINES_BELOW_INPUT = 3;
const MAX_TYPED_LENGTH = 20;
const TYPABLE_CHARACTER = /^[\d.]$/;
const SEGMENT_START = /(?=\.)/;
const ACCEPTED_ANSWER = /^(o|oui|y|yes)?$/i;
const CANCEL_EXIT_CODE = 130;

const HIDE_CURSOR = "\x1b[?25l";
const SHOW_CURSOR = "\x1b[?25h";
const BLINKING_BAR_CURSOR = "\x1b[5 q";
const DEFAULT_CURSOR = "\x1b[0 q";
const ERASE_BELOW = "\x1b[J";
const moveUp = (lines) => `\x1b[${lines}A`;
const moveDown = (lines) => `\x1b[${lines}B`;
const moveToColumn = (column) => `\x1b[${column}G`;

const YELLOW = "#ffd23f";
const paintYellow = (text) => styleText(YELLOW, text);

function ensureTerminal() {
  if (!process.stdin.isTTY) {
    throw new Error(
      "Terminal non interactif : précisez le type de version et --yes",
    );
  }
}

export function cancel() {
  console.log(styleText("yellow", "\nOpération annulée"));
  process.exit(CANCEL_EXIT_CODE);
}

export async function confirm(question) {
  ensureTerminal();

  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  terminal.on("SIGINT", cancel);

  try {
    const answer = await terminal.question(`${question} (O/n) `);
    return ACCEPTED_ANSWER.test(answer.trim());
  } finally {
    terminal.close();
  }
}

function highlightChange(current, next) {
  const currentSegments = current.split(SEGMENT_START);
  const nextSegments = next.split(SEGMENT_START);
  const changeIndex = nextSegments.findIndex(
    (segment, index) => segment !== currentSegments[index],
  );
  const kept = nextSegments.slice(0, changeIndex).join("");
  const changed = nextSegments.slice(changeIndex).join("");

  return `${kept}${paintYellow(changed)}`;
}

function createMenu({ current, choices, example, formatHelp }) {
  const customIndex = choices.length;
  const rowCount = customIndex + 1;
  const height = customIndex + LINES_BELOW_INPUT;
  const labels = [...choices.map(({ label }) => label), CUSTOM_LABEL];
  const labelWidth =
    Math.max(...labels.map(({ length }) => length)) + COLUMN_GAP;

  const isTyping = ({ selectedIndex }) => selectedIndex === customIndex;

  function renderRow(label, value, isSelected) {
    const content = `${label.padEnd(labelWidth)}${value}`;
    if (!isSelected) return `${" ".repeat(POINTER.length)}${content}`;

    return styleText("bold", `${paintYellow(POINTER)}${content}`);
  }

  function renderCustomRow(state) {
    const { typed } = state;
    if (!isTyping(state)) return renderRow(CUSTOM_LABEL, typed, false);

    const input = typed ? paintYellow(typed) : styleText("dim", example);
    return renderRow(CUSTOM_LABEL, input, true);
  }

  function renderHelp(state) {
    if (state.isInvalid) {
      return styleText("yellow", `Format attendu : ${formatHelp}`);
    }

    const action = isTyping(state) ? "Tapez le numéro" : "↑↓ choisir";
    return styleText("dim", `${action} · Entrée valider · Échap annuler`);
  }

  function placeInputCursor({ typed }) {
    const column = POINTER.length + labelWidth + typed.length + 1;
    return [
      moveUp(LINES_BELOW_INPUT),
      moveToColumn(column),
      BLINKING_BAR_CURSOR,
      SHOW_CURSOR,
    ].join("");
  }

  function render(state) {
    const rows = choices.map(({ label, version }, index) => {
      const isSelected = index === state.selectedIndex;
      return renderRow(
        label,
        isSelected ? highlightChange(current, version) : version,
        isSelected,
      );
    });
    const lines = [...rows, renderCustomRow(state), "", renderHelp(state), ""];

    return `${lines.join("\n")}${isTyping(state) ? placeInputCursor(state) : ""}`;
  }

  function erase(state) {
    const leaveInput = isTyping(state)
      ? `${moveDown(LINES_BELOW_INPUT)}\r`
      : "";
    return `${HIDE_CURSOR}${leaveInput}${moveUp(height)}${ERASE_BELOW}`;
  }

  function selectRow(index, typed) {
    return { selectedIndex: (index + rowCount) % rowCount, typed };
  }

  function applyKey(state, character, { name }) {
    const { selectedIndex, typed } = state;
    if (name === "up") return selectRow(selectedIndex - 1, typed);
    if (name === "down") return selectRow(selectedIndex + 1, typed);
    if (!isTyping(state)) return state;

    if (name === "backspace") {
      return { selectedIndex, typed: typed.slice(0, -1) };
    }

    const canType =
      TYPABLE_CHARACTER.test(character) && typed.length < MAX_TYPED_LENGTH;
    return canType ? { selectedIndex, typed: `${typed}${character}` } : state;
  }

  const getVersion = ({ selectedIndex, typed }) =>
    choices[selectedIndex]?.version ?? typed;

  return { render, erase, applyKey, getVersion };
}

const isCancelKey = ({ name, ctrl }) =>
  name === "escape" || (ctrl && name === "c");
const isValidationKey = ({ name }) => name === "return" || name === "enter";

export async function selectVersion({ isValid, ...options }) {
  ensureTerminal();

  const { stdin, stdout } = process;
  const menu = createMenu(options);
  let state = { selectedIndex: 0, typed: "" };

  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdin.resume();
  stdout.write(`${HIDE_CURSOR}${menu.render(state)}`);

  try {
    for await (const [character, key] of on(stdin, "keypress")) {
      if (isCancelKey(key)) return undefined;

      const version = menu.getVersion(state);
      if (isValidationKey(key) && isValid(version)) return version;

      const nextState = isValidationKey(key)
        ? { ...state, isInvalid: true }
        : menu.applyKey(state, character, key);
      stdout.write(`${menu.erase(state)}${menu.render(nextState)}`);
      state = nextState;
    }
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    stdout.write(`${menu.erase(state)}${DEFAULT_CURSOR}${SHOW_CURSOR}`);
  }
}
