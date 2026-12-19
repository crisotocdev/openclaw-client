import { migrateHistory } from "./history";
import AsyncStorage from "@react-native-async-storage/async-storage";

export const API_KEY = "meribot_api";
export const HISTORY_KEY = "meribot_cmd_history";
export const TOKEN_KEY = "meribot_token";

const legacyKeys = {
  [API_KEY]: "moltbot_api",
  [HISTORY_KEY]: "moltbot_cmd_history",
  [TOKEN_KEY]: "moltbot_token",
};

type Key = keyof typeof legacyKeys;
export const legacyTokenKey = legacyKeys[TOKEN_KEY];

// Serialize migration with writes and logout, including concurrent startup reads.
const pending = new Map<Key, Promise<void>>();

function enqueue<T>(key: Key, operation: () => Promise<T>) {
  const result = (pending.get(key) ?? Promise.resolve()).then(operation);
  pending.set(key, result.then(() => {}, () => {}));
  return result;
}

export const storage = {
  loadHistory() {
    return enqueue(HISTORY_KEY, () =>
      migrateHistory(AsyncStorage, HISTORY_KEY, legacyKeys[HISTORY_KEY]));
  },

  getItem(key: Exclude<Key, typeof HISTORY_KEY>) {
    return enqueue(key, async () => {
      const current = await AsyncStorage.getItem(key);
      if (current !== null) return current;

      const previous = await AsyncStorage.getItem(legacyKeys[key]);
      if (previous !== null) {
        try {
          await AsyncStorage.setItem(key, previous);
          await AsyncStorage.removeItem(legacyKeys[key]);
        } catch {
          // Keep using the saved value if migration cannot finish.
        }
      }
      return previous;
    });
  },

  setItem(key: Key, value: string) {
    return enqueue(key, () => AsyncStorage.setItem(key, value));
  },

  removeItem(key: Key) {
    return enqueue(key, () => AsyncStorage.multiRemove([legacyKeys[key], key]));
  },
};
