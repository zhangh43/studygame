import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { isTrustedMutation } from "@/lib/auth";
import { config } from "@/lib/config";
import { entityTypes, ProjectError } from "@/lib/project-store";
import { limitedBody, openSchoolProject, projectFailure, schoolCookie } from "@/lib/project-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const schema = z.object({ operation: z.enum(["me", "setup", "login", "logout", "users", "createUser", "list", "save", "submitLesson", "completeFollowUp", "photos", "moderatePhoto"]), input: z.unknown().optional() }).strict();
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isTrustedMutation(request)) return NextResponse.json({ error: "Untrusted origin" }, { status: 403 });
  let project: Awaited<ReturnType<typeof openSchoolProject>> | undefined;
  try {
    const { id } = await context.params;
    const { operation, input } = schema.parse(JSON.parse((await limitedBody(request, 1024 * 1024)).toString("utf8")));
    project = await openSchoolProject(id);
    const { store, isCreator } = project;
    const jar = await cookies();
    const token = jar.get(schoolCookie(id))?.value;
    const user = store.authenticate(token);
    if (operation === "me") return NextResponse.json({ user, initialized: store.initialized(), canSetup: isCreator && !store.initialized() }, { headers: { "Cache-Control": "no-store" } });
    if (operation === "setup") return NextResponse.json(await store.setup(input, isCreator));
    if (operation === "login") {
      const credentials = z.object({ username: z.string(), password: z.string() }).strict().parse(input);
      const result = await store.login(credentials.username, credentials.password);
      jar.set(schoolCookie(id), result.token, { httpOnly: true, secure: new URL(config.appUrl()).protocol === "https:", sameSite: "strict", path: `/api/projects/${id}`, maxAge: 7 * 86400 });
      return NextResponse.json({ user: result.user });
    }
    if (operation === "logout") {
      store.logout(token);
      jar.set(schoolCookie(id), "", { httpOnly: true, sameSite: "strict", path: `/api/projects/${id}`, maxAge: 0 });
      return NextResponse.json({ ok: true });
    }
    if (!user) throw new ProjectError("Sign in with this school's account to access its data.", 401);
    let result: unknown;
    switch (operation) {
      case "users": result = store.users(user); break;
      case "createUser": result = await store.createUser(user, input); break;
      case "list": result = store.list(user, z.enum(entityTypes).parse(input)); break;
      case "save": result = store.save(user, input); break;
      case "submitLesson": result = store.submitLesson(user, input); break;
      case "completeFollowUp": result = store.completeFollowUp(user, input); break;
      case "photos": result = store.photoMetadata(user); break;
      case "moderatePhoto": result = store.moderatePhoto(user, input); break;
    }
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return projectFailure(error); }
  finally { project?.store.close(); }
}
