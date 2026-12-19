import { storage, TOKEN_KEY, legacyTokenKey } from "@/storage";
import { Platform } from "react-native";

function canUseLocalStorage() {
    try {
        return typeof window !== "undefined" && !!window.localStorage;
    } catch {
        return false;
    }
}

export async function getToken(): Promise<string | null> {
    try {
        const t = await storage.getItem(TOKEN_KEY);
        if (t && t.trim()) return t.trim();
    } catch { }

    if (Platform.OS === "web" && canUseLocalStorage()) {
        try {
            let t = window.localStorage.getItem(TOKEN_KEY);
            if (t === null) {
                t = window.localStorage.getItem(legacyTokenKey);
                if (t !== null) {
                    try {
                        window.localStorage.setItem(TOKEN_KEY, t);
                        window.localStorage.removeItem(legacyTokenKey);
                    } catch { }
                }
            }
            return t && t.trim() ? t.trim() : null;
        } catch { }
    }

    return null;
}

export async function setToken(token: string): Promise<void> {
    const cleaned = (token ?? "").trim();
    if (!cleaned) return;

    try {
        await storage.setItem(TOKEN_KEY, cleaned);
        return;
    } catch { }

    if (Platform.OS === "web" && canUseLocalStorage()) {
        try {
            window.localStorage.setItem(TOKEN_KEY, cleaned);
        } catch { }
    }
}

export async function clearToken(): Promise<void> {
    try {
        await storage.removeItem(TOKEN_KEY);
    } catch { }

    if (Platform.OS === "web" && canUseLocalStorage()) {
        try {
            window.localStorage.removeItem(legacyTokenKey);
            window.localStorage.removeItem(TOKEN_KEY);
        } catch { }
    }
}