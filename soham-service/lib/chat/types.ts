/**
 * The wire format between the app and its own API, and the shapes the UI renders.
 *
 * One file, because these two ends are the same contract: a change here that does
 * not compile on one side is the compiler doing the integration test.
 */

export type Role = 'user' | 'assistant' | 'system';

export interface ChatMessage {
  id: string;
  role: Role;
  content: string;
  /** Present once the stream finishes: which engine answered, and how fast. */
  meta?: MessageMeta;
  toolCalls?: ToolCall[];
  error?: string;
}

export interface MessageMeta {
  mode: 'demo' | 'live';
  model: string;
  ms: number;
  tokens?: number;
}

export interface ToolCall {
  id: string;
  name: string;
  status: 'running' | 'done' | 'failed';
  summary: string;
  /** ms the tool itself took, when the server knows. */
  ms?: number;
}

/** Server-sent events, named so the client can switch on them. */
export type StreamEvent =
  | { event: 'meta'; data: { mode: 'demo' | 'live'; model: string } }
  | { event: 'tool'; data: ToolCall }
  | { event: 'token'; data: { text: string } }
  | { event: 'done'; data: { ms: number; tokens: number } }
  | { event: 'error'; data: { message: string } };

export interface ChatRequestBody {
  messages: Array<{ role: Role; content: string }>;
  /** `false` turns the handwriting renderer off for this request. */
  ink?: boolean;
}
