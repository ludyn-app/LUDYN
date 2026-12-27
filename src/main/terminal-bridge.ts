import type { MessageFromCore, MessageToCore } from '../core/process-protocol.ts';
import type { TerminalHost, TerminalProcess } from '../core/terminal/host.ts';

/**
 * Carries out core's terminal requests on a terminal host and sends what happens back.
 * core decides what runs; this side only runs it.
 */
export class TerminalBridge {
  #host: TerminalHost;
  #send: (message: MessageToCore) => void;
  #terminals = new Map<string, TerminalProcess>();

  constructor(host: TerminalHost, send: (message: MessageToCore) => void) {
    this.#host = host;
    this.#send = send;
  }

  /** Returns true when the message was a terminal request. */
  handle(message: MessageFromCore): boolean {
    switch (message.type) {
      case 'terminal.spawn': {
        const { terminalId } = message;
        let terminal: TerminalProcess;
        try {
          terminal = this.#host.spawn(message);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          this.#send({ type: 'terminal.data', terminalId, data: `\r\n${reason}\r\n` });
          this.#send({ type: 'terminal.exit', terminalId, exitCode: 1 });
          return true;
        }
        this.#terminals.set(terminalId, terminal);
        terminal.onStarted?.((pid) => this.#send({ type: 'terminal.started', terminalId, pid }));
        terminal.onData((data) => this.#send({ type: 'terminal.data', terminalId, data }));
        terminal.onExit((exitCode) => {
          this.#terminals.delete(terminalId);
          this.#send({ type: 'terminal.exit', terminalId, exitCode });
        });
        return true;
      }
      case 'terminal.write':
        this.#terminals.get(message.terminalId)?.write(message.data);
        return true;
      case 'terminal.resize':
        this.#terminals.get(message.terminalId)?.resize(message.columns, message.rows);
        return true;
      case 'terminal.kill':
        this.#terminals.get(message.terminalId)?.kill();
        return true;
      default:
        return false;
    }
  }
}
