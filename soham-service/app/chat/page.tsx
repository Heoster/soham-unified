import type { Metadata } from 'next';

import { ChatShell } from '@/components/chat/ChatShell';

export const metadata: Metadata = {
  title: 'Chat · SOHAM',
  description: 'Streaming chat with handwriting animation, in a single Next.js deployment.',
};

export default function ChatPage() {
  return <ChatShell />;
}
