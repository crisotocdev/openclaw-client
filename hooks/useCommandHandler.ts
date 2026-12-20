import { command, type CommandResponse, parseStatus, type StatusResponse } from "@/api";
import { useRef, useState } from "react";

export function metrics(status: StatusResponse) {
  const gb = (mb?: number) => mb == null ? "—" : (mb / 1024).toFixed(1);
  return [
    "MeriCore " + (status.version ?? "—") + " · Uptime " + (status.uptime ?? "—"),
    "CPU " + (status.cpu == null ? "—" : status.cpu.toFixed(1) + "%") +
      " · RAM " + gb(status.ram_used) + " / " + gb(status.ram_total) + " GB",
  ].join("\n");
}

function renderCmdResult(data: CommandResponse, line: string, status?: StatusResponse) {
  const prompt = "meribot@" + (data.role || "user").toLowerCase() + " > " + line;
  const body = status ? [
    metrics(status),
    [status.status, status.os, status.pid != null ? "PID " + status.pid : null]
      .filter(Boolean).join(" · "),
  ].join("\n") : data.response;
  return [prompt, data.ok ? "[OK]" : "[ERROR]", body || "(sin respuesta)", ""].join("\n");
}

type Options = {
  base: string;
  token: string;
  onResult: (text: string) => void;
  onStatus: (status: StatusResponse) => void;
  onOk: (ok: boolean) => void;
  onError: (error: unknown) => void;
};

export function useCommandHandler({ base, token, onResult, onStatus, onOk, onError }: Options) {
  const [cmdLoading, setCmdLoading] = useState(false);
  const executing = useRef(false);

  async function executeCommand(message: string) {
    if (executing.current || !base || !token || !message) return;
    executing.current = true;
    setCmdLoading(true);
    try {
      const data = await command(base, { token, message });
      let status: StatusResponse | undefined;
      if (data.ok && data.command.toUpperCase() === "STATUS") {
        status = parseStatus(data.response);
        onStatus(status);
      }
      onResult(renderCmdResult(data, message, status));
      onOk(data.ok);
      return data;
    } catch (error) {
      onOk(false);
      onError(error);
    } finally {
      executing.current = false;
      setCmdLoading(false);
    }
  }

  return { executeCommand, cmdLoading };
}
