import { readProjectFiles, writeProjectFiles, validateProjectFiles } from "@/lib/projects/files";
import { PROJECT_POLICY, buildProjectPrompt } from "@/lib/harness/project-prompt";
import { runnerRequest } from "@/lib/projects/runner";
import type { GameHarness, HarnessEvent, HarnessRequest } from "@/lib/harness/types";
export class IsolatedProjectHarness implements GameHarness {
  async *run(request: HarnessRequest): AsyncGenerator<HarnessEvent> {
    if (!request.projectId || !request.tenantId) throw new Error("Project identity is required");
    const response = await runnerRequest(`/v1/generate/${request.projectId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ files: await readProjectFiles(request.tenantId, request.projectId), prompt: buildProjectPrompt(request.message), policy: PROJECT_POLICY, sessionId: request.sessionId }) }, 20 * 60_000);
    if (!response.ok || !response.body) { const value = await response.json().catch(() => ({})); throw new Error(value.error ?? "Could not start the isolated coding container"); }
    let buffer = "", receivedSource = false;
    const reader = response.body.getReader(), decoder = new TextDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read(); buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split("\n"); buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line) continue;
          const event = JSON.parse(line);
          if (event.type === "error") throw new Error(event.message);
          if (event.type === "source") { await writeProjectFiles(request.tenantId, request.projectId, validateProjectFiles(event.files)); receivedSource = true; }
          else if (["session", "activity", "assistant", "files"].includes(event.type)) yield event as HarnessEvent;
        }
        if (done) break;
      }
    } finally { reader.releaseLock(); }
    if (!receivedSource) throw new Error("The isolated coding container returned no source package");
    yield { type: "done" };
  }
}
