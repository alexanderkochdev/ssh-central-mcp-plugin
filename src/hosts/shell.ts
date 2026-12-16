/** Quotet einen Wert als genau ein POSIX-Shell-Argument. */
export function quoteShellArgument(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * API 2.0.0 kennt kein eigenes Arbeitsverzeichnis. Das Verzeichnis wird daher als erstes
 * gequotetes Argument an `cd --` uebergeben; das eigentliche Kommando bleibt unveraendert.
 */
export function commandWithWorkingDirectory(command: string, workingDirectory: string | undefined): string {
  return workingDirectory === undefined ? command : `cd -- ${quoteShellArgument(workingDirectory)} && ${command}`;
}

/** Kuerzt eine Zeichenkette auf ein Byte-Limit, ohne ein Mehrbyte-Zeichen zu zerschneiden. */
export function truncateToBytes(text: string, maximumBytes: number): { text: string; isTruncated: boolean } {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maximumBytes) return { text, isTruncated: false };
  const decoder = new TextDecoder('utf-8', { fatal: false });
  return { text: decoder.decode(bytes.subarray(0, maximumBytes)), isTruncated: true };
}
