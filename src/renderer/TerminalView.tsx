import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef } from 'react';
import type { Session, TerminalClientMessage, TerminalServerMessage } from '../shared/api-types.ts';
import { allowedSize, behindPseudoconsole, KEEP_LINES } from '../shared/terminal-sizes.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { TerminalInput } from './terminal-input.ts';
import { Printer } from './show-printed.ts';
import { inputSource } from './input-source.ts';

interface Props {
  client: ApiClient;
  session: Session;
  /** False: show what the session printed, read-only. */
  live: boolean;
  /** True for the pane that has the keyboard: the terminal takes the focus when this turns on. */
  focused: boolean;
  fontSize: number;
  /** Empty: the font that ships with LUDYN. */
  fontFamily: string;
  /**
   * The CLI was just started by the first message's send (2026-12-05): once live, the terminal takes the keyboard even
   * from the message box, so the CLI's own first question (its trust question) is answered there. Only the focus
   * moves; no key is sent.
   */
  takeKeyboard?: boolean;
}

export const BUILT_IN_FONT = '"LUDYN Mono", Consolas, monospace';
/** The terminal's colours, taken from tokens.css so that they have one source. */
export function themeFromTokens() {
  const tokens = getComputedStyle(document.documentElement);
  const token = (name: string) => tokens.getPropertyValue(name).trim();
  return {
    background: token('--terminal'),
    foreground: token('--terminal-text'),
    cursor: token('--warm'),
    selectionBackground: token('--terminal-selection'),
  };
}

/**
 * The keyboard into the terminal without scrolling: xterm's own focus() focuses its hidden textarea, and the browser
 * then scrolls the pane's work column to it, past the consent card above.
 */
function focusWithoutScroll(terminal: Terminal | null): void {
  if (!terminal) return;
  if (terminal.textarea) terminal.textarea.focus({ preventScroll: true });
  else terminal.focus();
}

/**
 * One member's terminal: an xterm.js screen wired to /sessions/{id}/terminal.
 * Keys go to the CLI untouched, except copy (Ctrl+C with a selection, Ctrl+Shift+C)
 * and paste (Ctrl+V, Ctrl+Shift+V), which behave as they do elsewhere on Windows.
 */
export function TerminalView({ client, session, live, focused, fontSize, fontFamily, takeKeyboard }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const refit = useRef<() => void>(() => {});

  useEffect(() => {
    const element = host.current!;
    const terminal = new Terminal({
      fontFamily: BUILT_IN_FONT,
      fontSize: 14,
      lineHeight: 1.15,
      scrollback: 10_000,
      cursorBlink: live,
      disableStdin: !live,
      theme: themeFromTokens(),
      ...KEEP_LINES,
      ...behindPseudoconsole(window.ludynShell.systemVersion),
    });
    terminalRef.current = terminal;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    // Opening goes through window.open, which main hands to the system browser.
    terminal.loadAddon(new WebLinksAddon((_event, uri) => window.open(uri)));
    terminal.open(element);
    // For automated checks that need to read the scrollback.
    (element as unknown as { terminal: Terminal }).terminal = terminal;

    const socket = client.openTerminal(session.id);
    let running = live;
    const send = (message: TerminalClientMessage) => {
      if (running && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    };
    // Keys typed while the connection is still opening wait for it.
    const say = (line: string) => terminal.write(`\r\n\x1b[2m[LUDYN] ${line}\x1b[0m\r\n`);
    const input = new TerminalInput(
      { get readyState() { return socket.readyState; }, send: (data, source) => socket.send(JSON.stringify({ type: 'input', data, source } satisfies TerminalClientMessage)) },
      say,
      { dropped: (count) => t('say.terminal.inputDropped', { count }), notConnected: (count) => t('say.terminal.notConnected', { count }) },
    );
    let opened = false;
    socket.addEventListener('open', () => {
      opened = true;
      if (running) input.opened();
    });
    socket.addEventListener('close', () => {
      if (!opened) input.failed();
    });
    // The pane's size is taken, and told to the CLI, only once what was printed before is shown: what the CLI prints for the new
    // size must not be shown at an old one.
    let replayed = false;
    const printer = new Printer(terminal, () => {
      replayed = true;
      fitToPane();
    });
    const showLastLines = (tooTall: boolean) => {
      const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen');
      if (!terminal.element || !screen) return;
      terminal.element.style.boxSizing = tooTall ? 'content-box' : '';
      terminal.element.style.height = tooTall ? `${screen.offsetHeight}px` : '';
      element.scrollTop = tooTall ? element.scrollHeight : 0;
    };
    const fitToPane = () => {
      if (!replayed || printer.busy) return;
      if (!running || element.clientWidth === 0 || element.clientHeight === 0) return;
      const pane = fit.proposeDimensions();
      if (!pane || !Number.isFinite(pane.cols) || !Number.isFinite(pane.rows)) return;
      const { columns, rows } = allowedSize(pane.cols, pane.rows);
      if (columns !== terminal.cols || rows !== terminal.rows) terminal.resize(columns, rows);
      // A pane with room for fewer lines than that shows the last ones, once xterm has drawn them.
      requestAnimationFrame(() => showLastLines(rows > pane.rows));
      send({ type: 'resize', columns: terminal.cols, rows: terminal.rows });
    };
    refit.current = fitToPane;

    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as TerminalServerMessage;
      if (message.type === 'ready') {
        // An old screen is replayed at the size it was printed in, so it looks as it did.
        if (!running) terminal.resize(message.session.columns, message.session.rows);
      } else if (message.type === 'output') {
        printer.show(message.data, message.sizes);
      } else {
        running = false;
        terminal.options.disableStdin = true;
        terminal.options.cursorBlink = false;
      }
    };

    // When the user last pressed a key or pasted here, so that the input log can tell keys from xterm's own replies.
    let lastKeyAt = Number.NEGATIVE_INFINITY;
    let lastPasteAt = Number.NEGATIVE_INFINITY;
    const onPaste = () => {
      lastPasteAt = performance.now();
    };
    element.addEventListener('paste', onPaste, true);
    const typed = terminal.onData((data) => {
      const now = performance.now();
      if (running) input.input(data, inputSource(data, now - lastKeyAt, now - lastPasteAt));
    });

    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type === 'keydown') lastKeyAt = performance.now();
      if (event.type !== 'keydown' || !event.ctrlKey) return true;
      const key = event.key.toLowerCase();
      if (key === 'c' && (event.shiftKey || terminal.hasSelection())) {
        void navigator.clipboard.writeText(terminal.getSelection());
        terminal.clearSelection();
        return false;
      }
      // Let the browser's own paste happen; xterm turns it into input.
      if (key === 'v') return false;
      return true;
    });

    const observer = new ResizeObserver(fitToPane);
    observer.observe(element);

    return () => {
      observer.disconnect();
      element.removeEventListener('paste', onPaste, true);
      typed.dispose();
      socket.close();
      printer.stop();
      terminal.dispose();
      terminalRef.current = null;
    };
  }, [client, session.id, live]);

  // Font settings apply at once.
  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    terminal.options.fontSize = fontSize;
    terminal.options.fontFamily = fontFamily.trim() === '' ? BUILT_IN_FONT : `${fontFamily}, ${BUILT_IN_FONT}`;
    refit.current();
  }, [fontSize, fontFamily, session.id, live]);

  useEffect(() => {
    if (!focused || !live) return;
    // The pane got the keyboard because the user went into one of its own fields (a worksheet slip's handwritten line,
    // the message box): leave the keyboard there. Taking it would send what they type to the CLI.
    const active = document.activeElement as HTMLElement | null;
    const pane = host.current?.closest('[data-testid="pane"]');
    const typingHere = active !== null && pane?.contains(active) && !host.current?.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
    if (!typingHere) focusWithoutScroll(terminalRef.current);
  }, [focused, live, session.id]);

  useEffect(() => {
    if (takeKeyboard && live) focusWithoutScroll(terminalRef.current);
  }, [takeKeyboard, live, session.id]);

  return <div className="terminal" data-testid="terminal" data-live={live} data-session={session.id} ref={host} />;
}
