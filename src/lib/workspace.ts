import path from "node:path";
import { config } from "@/lib/config";
export function workspacePath(tenantId: string, projectId: string): string {
  if (![tenantId, projectId].every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) throw new Error("Invalid workspace identifier");
  return path.join(config.workspaceRoot(), tenantId, projectId);
}
