import { z } from "zod";
import { getSession } from "@/lib/auth";
import { queryOne } from "@/lib/db";
import { ProjectError, ProjectStore, projectDatabasePath } from "@/lib/project-store";
import { NextResponse } from "next/server";

export async function openSchoolProject(id: string) {
  if (!z.uuid().safeParse(id).success) throw new ProjectError("Project not found", 404);
  const platformSession = await getSession();
  const project = await queryOne<{ tenantId: string; creatorId: string }>(
    `SELECT tenant_id AS "tenantId", creator_user_id AS "creatorId" FROM games
      WHERE id=$1 AND kind='project' AND (status='published' OR (tenant_id=$2 AND creator_user_id=$3))`,
    [id, platformSession?.tenantId ?? null, platformSession?.userId ?? null]);
  if (!project) throw new ProjectError("Project not found", 404);
  return { store: new ProjectStore(projectDatabasePath(project.tenantId, id)), isCreator: platformSession?.userId === project.creatorId };
}
export const schoolCookie = (id: string) => `school_project_${id.replaceAll("-", "")}`;
export function projectFailure(error: unknown) {
  if (error instanceof ProjectError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof z.ZodError || error instanceof SyntaxError) return NextResponse.json({ error: "Invalid school project request. Check the required fields." }, { status: 400 });
  console.error("School project request failed", error instanceof Error ? error.name : "UnknownError");
  return NextResponse.json({ error: "Could not save or load school data. Please retry." }, { status: 500 });
}
export async function limitedBody(request: Request, maximum: number) {
  if (Number(request.headers.get("content-length")) > maximum) throw new ProjectError("Request is too large.", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new ProjectError("Request body is required.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maximum) { await reader.cancel(); throw new ProjectError("Request is too large.", 413); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
