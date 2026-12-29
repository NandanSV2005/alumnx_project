export type MessageSender = 'user' | 'bot';

export interface FileAttachment {
  name: string;
  size: number;
  extension: '.pdf' | '.docx';
}

export interface ChatMessage {
  id: string;
  sender: MessageSender;
  timestamp: string;
  text?: string;
  attachment?: FileAttachment;
}
