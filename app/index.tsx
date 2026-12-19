import { storage, API_KEY, TOKEN_KEY } from "@/storage";
import { router } from "expo-router";
import { useEffect } from "react";
import { ActivityIndicator, View } from "react-native";

async function verifyToken(apiBase: string, token: string) {
  const res = await fetch(`${apiBase}/auth/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });

  return res.ok;
}

export default function Index() {
  useEffect(() => {
    (async () => {
      const apiBase = (await storage.getItem(API_KEY))?.trim();
      const token = (await storage.getItem(TOKEN_KEY))?.trim();

      if (!apiBase || !token) {
        router.replace("/login");
        return;
      }

      try {
        const ok = await verifyToken(apiBase, token);

        if (ok) {
          router.replace("/home");
        } else {
          await storage.removeItem(TOKEN_KEY);
          router.replace("/login");
        }
      } catch {
        router.replace("/login");
      }
    })();
  }, []);

  return (
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
      <ActivityIndicator size="large" />
    </View>
  );
}