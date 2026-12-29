import { quoteShellArgument } from './shell';

/**
 * Ersetzt die Login-Shell durch eine ohne Aliasse, Prompt-Hooks und Zeileneditor, damit Kommandos sich so
 * verhalten wie ohne Session. Neuere SSH-Central-Versionen erledigen das selbst.
 */
export const CLEAN_SHELL_COMMAND =
  "exec env PS1= PS2= /bin/sh -c 'if command -v bash >/dev/null 2>&1; " +
  "then exec bash --noprofile --norc --noediting +H -i; else exec sh -i; fi'";

/** Kein Pager und keine auf 80 Spalten gekuerzten Tabellen (`ps`, `systemctl`). */
const PREPARE_COMMANDS = [
  "PS1=''; PS2=''; unset HISTFILE",
  '[ -z "$BASH_VERSION" ] || shopt -u checkwinsize',
  'export PAGER=cat GIT_PAGER=cat SYSTEMD_PAGER=cat MANPAGER=cat COLUMNS=500',
];

const DIRECTORY_START = '\x1b]7717;directory;';
const DIRECTORY_END = '\x07';
/** Kurz genug fuer die Zeilengrenze eines Terminals (4096 Bytes), auch bei maximalem Quoting und Mehrbyte-Zeichen. */
const CHUNK_LENGTH = 800;

export function createPrepareCommand(isHidden: boolean): string {
  const terminal = isHidden ? 'export TERM=dumb; stty -echo cols 500 2>/dev/null' : 'stty -echo 2>/dev/null';
  return [...PREPARE_COMMANDS, terminal].join('\n');
}

/**
 * Fuehrt ein Kommando in der laufenden Shell aus und meldet danach das aktuelle Verzeichnis. `command eval` haelt
 * Syntaxfehler im Kommando, sodass sie die Session nicht blockieren. Mit `workingDirectory` laeuft es in einer
 * Subshell: das Verzeichnis der Session bleibt dann unveraendert.
 */
export function createSessionCommand(
  command: string,
  options: { workingDirectory?: string | undefined; isInteractive: boolean },
): string {
  const characters = Array.from(command);
  const assignments: string[] = [];
  for (let start = 0; start < characters.length; start += CHUNK_LENGTH) {
    const chunk = quoteShellArgument(characters.slice(start, start + CHUNK_LENGTH).join(''));
    assignments.push(start === 0 ? `__mcp=${chunk}` : `__mcp=$__mcp${chunk}`);
  }
  const evaluation = 'command eval "$__mcp"';
  const invocation =
    options.workingDirectory === undefined
      ? evaluation
      : `(cd -- ${quoteShellArgument(options.workingDirectory)} && ${evaluation})`;
  return [
    ...assignments,
    // Ohne Fenster kann niemand antworten: lesende Kommandos sollen enden statt warten.
    options.isInteractive ? invocation : `${invocation} </dev/null`,
    '__mcp=$?',
    `printf '\\033]7717;directory;%s\\007' "$PWD"`,
    '(exit $__mcp)',
  ].join('\n');
}

/** Trennt Kommando-Ausgabe und Verzeichnis und entfernt Terminal-Steuerzeichen. */
export function parseSessionOutput(raw: string): { output: string; directory: string | undefined } {
  const start = raw.lastIndexOf(DIRECTORY_START);
  const end = start < 0 ? -1 : raw.indexOf(DIRECTORY_END, start);
  if (end < 0) return { output: cleanTerminalText(raw), directory: undefined };
  return {
    output: cleanTerminalText(raw.slice(0, start)),
    directory: raw.slice(start + DIRECTORY_START.length, end) || undefined,
  };
}

/** Muss vor der Redaktion laufen: Farbcodes mitten in einem Secret wuerden den Abgleich verhindern. */
export function cleanTerminalText(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex -- OSC-Sequenzen, z. B. Fenstertitel
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g, '')
      // eslint-disable-next-line no-control-regex -- CSI-Sequenzen, z. B. Farben
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      // eslint-disable-next-line no-control-regex -- uebrige Escape-Sequenzen
      .replace(/\x1b[ -/]*[0-~]/g, '')
      .replace(/\r+\n/g, '\n')
  );
}
