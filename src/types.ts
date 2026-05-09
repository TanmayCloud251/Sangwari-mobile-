export interface Message {
  id: string;
  role: 'user' | 'model';
  content: string;
  timestamp: number;
}

export interface ChatSession {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
}

export interface UserSettings {
  primaryColor: string;
  fontSize: 'small' | 'medium' | 'large';
  theme: 'light' | 'dark' | 'earthy';
  userName: string;
}

export interface AppState {
  sessions: ChatSession[];
  currentSessionId: string | null;
  settings: UserSettings;
  isOnboarded: boolean;
}
