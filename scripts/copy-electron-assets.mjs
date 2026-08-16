import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const source = join("electron", "db", "migrations", "001-initial.sql");
const destination = join("dist", "electron", "db", "migrations", "001-initial.sql");

mkdirSync(dirname(destination), { recursive: true });
copyFileSync(source, destination);
