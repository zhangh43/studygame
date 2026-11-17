import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isTrustedMutation } from "@/lib/auth";
import { limitedBody, openSchoolProject, projectFailure, schoolCookie } from "@/lib/project-access";
import { ProjectError } from "@/lib/project-store";

export const runtime = "nodejs";
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isTrustedMutation(request)) return NextResponse.json({ error: "Untrusted origin" }, { status: 403 });
  let project: Awaited<ReturnType<typeof openSchoolProject>> | undefined;
  try {
    const { id } = await context.params;
    project = await openSchoolProject(id);
    const user = project.store.authenticate((await cookies()).get(schoolCookie(id))?.value);
    if (!user) throw new ProjectError("Sign in with this school's account to upload photos.", 401);
    const bytes = await limitedBody(request, 97 * 1024 * 1024);
    const form = await new Response(bytes, { headers: { "Content-Type": request.headers.get("content-type") ?? "" } }).formData();
    const metadata = JSON.parse(String(form.get("metadata")));
    const files = form.getAll("photos");
    if (files.some(file => typeof file === "string")) throw new ProjectError("Invalid photo upload.");
    const photos = await Promise.all((files as File[]).map(async file => ({ mime: file.type, bytes: Buffer.from(await file.arrayBuffer()) })));
    return NextResponse.json(project.store.uploadPhotos(user, metadata, photos), { status: 201 });
  } catch (error) { return projectFailure(error); }
  finally { project?.store.close(); }
}
