import { Redirect } from "expo-router";
import { ActivityIndicator } from "react-native";
import { useAuth } from "@/auth/AuthContext";

export default function Index() {
  const { loading, token } = useAuth();
  if (loading) return <ActivityIndicator size="large" />;
  return <Redirect href={token ? "/home" : "/login"} />;
}
