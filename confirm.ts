import { Alert, Platform } from "react-native";

export function confirmAction(title: string, detail: string) {
  if (Platform.OS === "web") return Promise.resolve(window.confirm(title + "\n\n" + detail));
  return new Promise<boolean>(resolve => {
    Alert.alert(title, detail, [
      { text: "Cancelar", style: "cancel", onPress: () => resolve(false) },
      { text: "Confirmar", style: "destructive", onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}
