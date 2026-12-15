'use client';

import type { AskResponse } from '@askmydoc/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { askQuestion, errorText } from '../api';
import { useSession } from '../session';

export type Turn = { id: string; question: string } & (
  | { state: 'pending' }
  | { state: 'answered'; reply: AskResponse }
  | { state: 'failed'; error: string }
);

type Conversation = {
  turns: Turn[];
  busy: boolean;
  ask(question: string): void;
  clear(): void;
};

const ConversationContext = createContext<Conversation | null>(null);

export function useConversation(): Conversation {
  const conversation = useContext(ConversationContext);
  if (!conversation)
    throw new Error('useConversation is only available inside the signed-in shell');
  return conversation;
}

// Lives in the shell, not the Ask page, so leaving Ask neither cancels nor loses an answer.
export function ConversationProvider({ children }: { children: ReactNode }) {
  const { onSignedOut } = useSession();
  const [turns, setTurns] = useState<Turn[]>([]);
  const nextId = useRef(0);
  const busy = turns.some((turn) => turn.state === 'pending');

  const clear = useCallback(() => {
    setTurns([]);
  }, []);

  useEffect(() => onSignedOut(clear), [onSignedOut, clear]);

  const ask = useCallback(
    (question: string) => {
      if (busy) return;
      const id = String((nextId.current += 1));
      // Ids are never reused, so a reply for a turn cleared since (e.g. by sign-out) matches nothing.
      const settle = (turn: Turn) => setTurns((all) => all.map((t) => (t.id === id ? turn : t)));
      setTurns((all) => [...all, { id, question, state: 'pending' }]);
      askQuestion(question).then(
        (reply) => settle({ id, question, state: 'answered', reply }),
        (err: unknown) => settle({ id, question, state: 'failed', error: errorText(err) }),
      );
    },
    [busy],
  );

  const conversation = useMemo(() => ({ turns, busy, ask, clear }), [turns, busy, ask, clear]);
  return (
    <ConversationContext.Provider value={conversation}>{children}</ConversationContext.Provider>
  );
}
