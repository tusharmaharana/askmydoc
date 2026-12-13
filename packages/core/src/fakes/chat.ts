import type { ChatMessage, ChatModel } from '../interfaces';

export type ChatScript = (
  messages: ChatMessage[],
  opts?: { temperature?: number; json?: boolean },
) => string;

/** Test chat model whose reply is whatever `script` returns for the messages. */
export class FakeChatModel implements ChatModel {
  constructor(private readonly script: ChatScript) {}

  async complete(
    messages: ChatMessage[],
    opts?: { temperature?: number; json?: boolean },
  ): Promise<string> {
    return this.script(messages, opts);
  }
}
