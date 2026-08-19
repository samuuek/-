import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { AsrSidecar, type ProcessTreeTerminator } from "./asr-sidecar";
import type { StructuredLogger } from "../logging/redacting-logger";

interface Options { userDataDirectory: string; processTreeTerminator: ProcessTreeTerminator; logger?: Pick<StructuredLogger, "error"> }
export interface LocalAsrRuntime { asr: AsrSidecar; paths: { executable: string; model: string } }

function contained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function createLocalAsrRuntime(options: Options): Promise<LocalAsrRuntime | null> {
  const configuredRoot = path.resolve(options.userDataDirectory, "local-ai", "asr");
  try {
    const root = await realpath(configuredRoot);
    const rootInfo = await lstat(configuredRoot);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) return null;
    const executable = await realpath(path.join(root, "radar-asr.exe"));
    const model = await realpath(path.join(root, "model.bin"));
    if (!contained(root, executable) || !contained(root, model)) return null;
    const [executableInfo, modelInfo] = await Promise.all([lstat(executable), lstat(model)]);
    if (!executableInfo.isFile() || executableInfo.isSymbolicLink() || !modelInfo.isFile() || modelInfo.isSymbolicLink()) return null;
    return { asr: new AsrSidecar({
      executable, modelPath: model, processTreeTerminator: options.processTreeTerminator,
      ...(options.logger === undefined ? {} : { logger: options.logger }),
    }), paths: { executable, model } };
  } catch {
    return null;
  }
}
