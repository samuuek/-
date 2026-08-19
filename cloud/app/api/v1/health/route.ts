export function GET(): Response {
  return Response.json({ status: "ok", schemaVersion: 1 });
}
