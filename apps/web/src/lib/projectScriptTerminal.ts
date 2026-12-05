export function findReusableProjectScriptTerminal(input: {
  readonly terminalIds: ReadonlyArray<string>;
  readonly activeTerminalId: string | null;
  readonly runningTerminalIds: ReadonlyArray<string>;
  /** A pending close would end the script's shell once the reopen runs. */
  readonly closingTerminalIds: ReadonlyArray<string>;
}): string | null {
  const idleTerminalIds = input.terminalIds.filter(
    (terminalId) =>
      !input.runningTerminalIds.includes(terminalId) &&
      !input.closingTerminalIds.includes(terminalId),
  );
  if (input.activeTerminalId !== null && idleTerminalIds.includes(input.activeTerminalId))
    return input.activeTerminalId;
  return idleTerminalIds[0] ?? null;
}
