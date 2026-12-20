import { ApiError, command, type CommandResponse } from "./api.ts";

export type LocalConfirmation = () => Promise<boolean>;

type Operation = {
  base: string;
  token: string;
  message: string;
  signal: AbortSignal;
  confirm?: LocalConfirmation;
  saveResult: (message: string, ok: boolean) => Promise<void>;
};

export async function runCommand({
  base, token, message, signal, confirm, saveResult,
}: Operation): Promise<CommandResponse | undefined> {
  if (signal.aborted) return;
  if (confirm && (!await confirm() || signal.aborted)) return;

  let result = await command(base, { token, message }, signal);
  if (signal.aborted) return;
  if (result.code === "CONFIRMATION_REQUIRED") {
    if (!confirm || !result.confirmationId) {
      throw new ApiError("invalid", "MeriCore requiere una confirmación local previa");
    }
    result = await command(base, { token, message, confirmationId: result.confirmationId }, signal);
    if (signal.aborted) return;
  }

  await saveResult(message, result.ok);
  return result;
}
