import type { LspClient } from './client';

let activeClient: LspClient | null = null;

export function setActiveLspClient(client: LspClient | null) {
  activeClient = client;
}

export function getActiveLspClient(): LspClient | null {
  return activeClient;
}

type RevealHandler = (uri: string, range?: { start: { line: number; character: number }; end: { line: number; character: number } }) => void;
let revealHandler: RevealHandler | null = null;

export function setEditorRevealHandler(handler: RevealHandler | null) {
  revealHandler = handler;
}

export function callEditorReveal(
  uri: string,
  range?: { start: { line: number; character: number }; end: { line: number; character: number } },
) {
  revealHandler?.(uri, range);
}
