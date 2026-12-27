import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, type MutableRefObject } from 'react';
import type { RunSheetTerminalServerMessage, TerminalClientMessage } from '../shared/api-types.ts';
import { behindPseudoconsole, KEEP_LINES } from '../shared/terminal-sizes.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { BUILT_IN_FONT, themeFromTokens } from './TerminalView.tsx';

/**
 * A run sheet entry's terminal: an xterm.js screen wired to /run-sheet/{id}/terminal. It shows what core kept (the
 * last 5,000 lines), then live output. The user may type into it while the command runs (an answer to the command's
 * own question); LUDYN types nothing itself.
 *
 * Control sequences: the same set-up as the members' terminals. No clipboard add-on is loaded, so output cannot
 * write the clipboard (OSC 52 is not handled); links open only when the user clicks them, and main hands only
 * http(s) to the system browser. Copy happens only on the user's own Ctrl+C with a selection, or Ctrl+Shift+C.
 */
export function RunSheetTerminal({ client, commandId, selection, connect = client.openRunSheetTerminal }: { client: ApiClient; commandId: string; selection: MutableRefObject<() => string>; /** Another terminal that speaks the same messages (signing a CLI in). */ connect?(id: string): WebSocket }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = host.current!;
    const terminal = new Terminal({ fontFamily: BUILT_IN_FONT, fontSize: 13, lineHeight: 1.15, scrollback: 6_000, cursorBlink: false, theme: themeFromTokens(), ...KEEP_LINES, ...behindPseudoconsole(window.ludynShell.systemVersion) });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.loadAddon(new WebLinksAddon((_event, uri) => window.open(uri)));
    terminal.open(element);
    // For automated checks that need to read the scrollback.
    (element as unknown as { terminal: Terminal }).terminal = terminal;
    selection.current = () => terminal.getSelection();

    const socket = connect(commandId);
    let running = false;
    const send = (message: TerminalClientMessage) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    };
    const fitToBox = () => {
      if (element.clientWidth === 0 || element.clientHeight === 0) return;
      fit.fit();
      if (running) send({ type: 'resize', columns: terminal.cols, rows: terminal.rows });
    };
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as RunSheetTerminalServerMessage;
      if (message.type === 'ready') {
        // A new run starts on a clean screen; a viewer connecting later gets what was kept right after this.
        terminal.reset();
        // What came first was cut off because of the limits (5,000 lines, 1,000,000 characters): say so above the rest.
        if (message.outputCut) terminal.write(`\x1b[2m[LUDYN] ${t('say.runSheet.outputCut')}\x1b[0m\r\n`);
        running = message.command.state === 'running';
        fitToBox();
      } else if (message.type === 'output') {
        terminal.write(message.data);
      } else {
        running = false;
      }
    };
    const typed = terminal.onData((data) => {
      if (running) send({ type: 'input', data });
    });
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown' || !event.ctrlKey) return true;
      const key = event.key.toLowerCase();
      if (key === 'c' && (event.shiftKey || terminal.hasSelection())) {
        void navigator.clipboard.writeText(terminal.getSelection());
        terminal.clearSelection();
        return false;
      }
      if (key === 'v') return false;
      return true;
    });
    const observer = new ResizeObserver(fitToBox);
    observer.observe(element);
    return () => {
      observer.disconnect();
      typed.dispose();
      socket.close();
      terminal.dispose();
      selection.current = () => '';
    };
  }, [connect, commandId, selection]);

  return <div className="runsheet__terminal" data-testid="run-sheet-terminal" data-command={commandId} ref={host} />;
}
