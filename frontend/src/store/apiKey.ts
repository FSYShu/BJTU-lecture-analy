import { create } from 'zustand';
import { getSiliconflowKeyStatus } from '@/api/settings';

interface ApiKeyState {
  hasApiKey: boolean;
  refreshApiKey: () => Promise<void>;
}

export const useApiKeyStore = create<ApiKeyState>((set) => ({
  hasApiKey: false,
  refreshApiKey: async () => {
    try {
      const s = await getSiliconflowKeyStatus();
      set({ hasApiKey: s.has_key });
    } catch {
      // ignore
    }
  },
}));