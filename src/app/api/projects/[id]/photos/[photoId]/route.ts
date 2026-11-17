import { cookies } from "next/headers";
import { openSchoolProject, projectFailure, schoolCookie } from "@/lib/project-access";
import { ProjectError } from "@/lib/project-store";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, context: { params: Promise<{ id: string; photoId: string }> }) {
  let project: Awaited<ReturnType<typeof openSchoolProject>> | undefined;
  try {
    const { id, photoId } = await context.params;
    project = await openSchoolProject(id);
    const user = project.store.authenticate((await cookies()).get(schoolCookie(id))?.value);
    if (!user) throw new ProjectError("School sign-in required.", 401);
    const photo = project.store.photo(user, photoId);
    return new Response(photo.bytes as Uint8Array<ArrayBuffer>, { headers: { "Content-Type": String(photo.mime), "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Disposition": `inline; filename="classroom-photo.${photo.mime === "image/jpeg" ? "jpg" : photo.mime === "image/png" ? "png" : "webp"}"` } });
  } catch (error) { return projectFailure(error); }
  finally { project?.store.close(); }
}
