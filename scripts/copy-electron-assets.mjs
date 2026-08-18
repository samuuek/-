import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

const sourceDirectory = join("electron", "db", "migrations");
const destinationDirectory = join("dist", "electron", "db", "migrations");

mkdirSync(destinationDirectory, { recursive: true });
for (const name of readdirSync(sourceDirectory).filter((entry) => entry.endsWith(".sql")).sort()) {
  copyFileSync(join(sourceDirectory, name), join(destinationDirectory, name));
}

const cloudConfigSource = join("electron", "cloud", "cloud-account-production.json");
const cloudConfigDestinationDirectory = join("dist", "electron", "cloud");
mkdirSync(cloudConfigDestinationDirectory, { recursive: true });
copyFileSync(cloudConfigSource, join(cloudConfigDestinationDirectory, "cloud-account-production.json"));
copyFileSync(
  join("electron", "cloud", "cloud-account-production-schema.cjs"),
  join(cloudConfigDestinationDirectory, "cloud-account-production-schema.cjs"),
);
