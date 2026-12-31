import { API_BASE_URL } from './client';

export type ChatContent = string | Array<
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
>;

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: ChatContent;
  quote?: string;
}

export interface ChatSSECallbacks {
  onToken: (content: string) => void;
  onError: (message: string) => void;
  onDone: () => void;
}

export async function streamChat(
  messages: ChatMessage[],
  callbacks: ChatSSECallbacks,
  signal?: AbortSignal,
  options?: { enableThinking?: boolean; enableSearch?: boolean; courseTitle?: string },
): Promise<void> {
  const token = localStorage.getItem('token');
  if (!token) {
    callbacks.onError('未登录');
    return;
  }

  const res = await fetch(`${API_BASE_URL}/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      messages,
      enable_thinking: options?.enableThinking ?? false,
      enable_search: options?.enableSearch ?? true,
      course_title: options?.courseTitle,
    }),
    signal,
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    callbacks.onError(data.message || `请求失败（HTTP ${res.status}）`);
    return;
  }

  const reader = res.body?.getReader();
  if (!reader) {
    callbacks.onError('无法读取响应流');
    return;
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (line.startsWith('event: ')) {
        currentEvent = line.slice(7).trim();
      } else if (line.startsWith('data: ')) {
        try {
          const data = JSON.parse(line.slice(6));
          if (currentEvent === 'token') {
            callbacks.onToken(data.content);
          } else if (currentEvent === 'error') {
            callbacks.onError(data.message);
          } else if (currentEvent === 'done') {
            callbacks.onDone();
            return;
          }
        } catch {
          // ignore parse errors
        }
        currentEvent = '';
      } else if (line.trim() === '') {
        currentEvent = '';
      }
    }
  }

  callbacks.onDone();
}