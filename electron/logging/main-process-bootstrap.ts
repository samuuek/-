import {
  installMainProcessOutputGuards,
  type MainProcessOutputGuardOptions,
} from "./main-process-output-guard";

export function bootstrapMainProcess(
  loadApplication: () => void,
  output: MainProcessOutputGuardOptions = {},
): void {
  installMainProcessOutputGuards(output);
  loadApplication();
}
