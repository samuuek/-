import { bootstrapMainProcess } from "./logging/main-process-bootstrap";

bootstrapMainProcess(() => {
  require("./main-production");
});
