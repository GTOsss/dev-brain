import type { WebSocket } from 'ws';
import {
  AbstractMessageReader,
  AbstractMessageWriter,
  type DataCallback,
  type Disposable,
  type Message,
  type MessageReader,
  type MessageWriter,
} from 'vscode-jsonrpc/node';

/**
 * Транспорт JSON-RPC поверх WebSocket: один JSON-RPC объект на один текстовый
 * кадр WebSocket (без Content-Length-фрейминга, который использует stdio).
 */
export class WsMessageReader extends AbstractMessageReader implements MessageReader {
  constructor(private readonly socket: WebSocket) {
    super();
  }

  listen(callback: DataCallback): Disposable {
    const onMessage = (data: any) => {
      try {
        const text = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
        const message = JSON.parse(text);
        callback(message);
      } catch (error) {
        this.fireError(error instanceof Error ? error : new Error(String(error)));
      }
    };
    const onClose = () => this.fireClose();
    const onError = (error: Error) => this.fireError(error);
    this.socket.on('message', onMessage);
    this.socket.on('close', onClose);
    this.socket.on('error', onError);
    return {
      dispose: () => {
        this.socket.off('message', onMessage);
        this.socket.off('close', onClose);
        this.socket.off('error', onError);
      },
    };
  }
}

export class WsMessageWriter extends AbstractMessageWriter implements MessageWriter {
  constructor(private readonly socket: WebSocket) {
    super();
  }

  write(msg: Message): Promise<void> {
    try {
      if (this.socket.readyState === this.socket.OPEN) {
        this.socket.send(JSON.stringify(msg));
      }
    } catch (error) {
      this.fireError(error instanceof Error ? error : new Error(String(error)), msg);
    }
    return Promise.resolve();
  }

  end(): void {
    // Соединение закрывается владельцем сессии.
  }
}
