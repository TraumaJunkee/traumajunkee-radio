/** Where text goes: a stream, or a collector in tests. */
export interface Output {
  write(chunk: string): unknown;
}

/**
 * Where typed answers come from. readLine returns the line including its newline, or an
 * empty string once input has ended, exactly like Python's readline.
 */
export interface LineInput {
  readonly isTTY: boolean;
  readLine(): Promise<string>;
  close(): void;
}

interface ReadableLike {
  isTTY?: boolean;
  setEncoding(encoding: BufferEncoding): unknown;
  on(event: "data", listener: (chunk: string) => void): unknown;
  on(event: "end" | "close", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  removeListener(event: string, listener: (...args: never[]) => void): unknown;
  pause(): unknown;
  resume(): unknown;
  destroy(): unknown;
}

/** Reads lines from a readable stream, pausing it between reads so it never holds the process open. */
export function lineInputFromStream(stream: ReadableLike): LineInput {
  let buffer = "";
  let ended = false;
  stream.setEncoding("utf8");
  return {
    isTTY: stream.isTTY === true,
    readLine(): Promise<string> {
      return new Promise<string>((resolve) => {
        const takeLine = (): boolean => {
          const newline = buffer.indexOf("\n");
          if (newline !== -1) {
            const line = buffer.slice(0, newline + 1);
            buffer = buffer.slice(newline + 1);
            resolve(line);
            return true;
          }
          if (ended) {
            const rest = buffer;
            buffer = "";
            resolve(rest);
            return true;
          }
          return false;
        };
        if (takeLine()) {
          return;
        }
        const detach = (): void => {
          stream.removeListener("data", onData);
          stream.removeListener("end", onEnd);
          stream.removeListener("close", onEnd);
          stream.removeListener("error", onEnd);
          stream.pause();
        };
        const onData = (chunk: string): void => {
          buffer += chunk;
          if (takeLine()) {
            detach();
          }
        };
        const onEnd = (): void => {
          ended = true;
          if (takeLine()) {
            detach();
          }
        };
        stream.on("data", onData);
        stream.on("end", onEnd);
        stream.on("close", onEnd);
        stream.on("error", onEnd);
        stream.resume();
      });
    },
    close(): void {
      stream.pause();
    },
  };
}

/** A fixed script of input for tests. */
export class StringInput implements LineInput {
  readonly isTTY: boolean;
  private remaining: string;

  constructor(text = "", options: { isTTY?: boolean } = {}) {
    this.remaining = text;
    this.isTTY = options.isTTY ?? false;
  }

  async readLine(): Promise<string> {
    const newline = this.remaining.indexOf("\n");
    const line = newline === -1 ? this.remaining : this.remaining.slice(0, newline + 1);
    this.remaining = this.remaining.slice(line.length);
    return line;
  }

  close(): void {}
}

/** Collects everything written to it. */
export class TextCollector implements Output {
  private parts: string[] = [];

  write(chunk: string): boolean {
    this.parts.push(chunk);
    return true;
  }

  get text(): string {
    return this.parts.join("");
  }
}
