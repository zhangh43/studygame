import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { queryOne,transaction } from "@/lib/db";
import { gameContentSecurityPolicy, readDraft } from "@/lib/game-files";
import { ensureProjectWorkspace, readProjectFiles } from "@/lib/projects/files";
import { prepareProjectDeployment,saveDeployment } from "@/lib/projects/deployment";
import { projectOwnerUrl,activateProject,finalizeProject,abortProject,runnerJson,type Deployment } from "@/lib/projects/runner";
import { projectErrorResponse,projectPendingResponse } from "@/lib/projects/response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return new Response("Unauthorized", { status: 401 });
  const { id } = await context.params;
  const game = await queryOne<{ id: string; kind: "game" | "project"; revision: number }>(
    "SELECT id,kind,draft_revision AS revision FROM games WHERE id=$1 AND tenant_id=$2 AND (kind='game' OR creator_user_id=$3)", [id,session.tenantId,session.userId]);
  if (!game) return new Response("Not found", { status: 404 });
  if (game.kind === "project") {
    let prepared=false,deployment:Deployment|null=null;
    try {
      // Check configuration before doing work or returning an access ticket.
      await projectOwnerUrl(id,"preview");
      const status=await transaction(async client=>{
        const locked=(await client.query<{revision:number}>("SELECT draft_revision AS revision FROM games WHERE id=$1 AND tenant_id=$2 AND creator_user_id=$3 AND kind='project' FOR UPDATE",[id,session.tenantId,session.userId])).rows[0];
        if(!locked)return 404;
        const running=await client.query("SELECT id FROM generation_jobs WHERE game_id=$1 AND status='running'",[id]);
        if(running.rowCount){
          const previous=await runnerJson<Deployment|null>(`/v1/status/${id}/preview`);
          // Serve committed code without reading a workspace being rewritten.
          return previous?.enabled&&!previous.pending?200:202;
        }
        await ensureProjectWorkspace(session.tenantId,id);
        await prepareProjectDeployment(session.tenantId,id,"preview",locked.revision,await readProjectFiles(session.tenantId,id));prepared=true;
        await activateProject(id,"preview");deployment=await finalizeProject(id,"preview");
        return 200;
      });
      if(status===404)return new Response("Not found",{status:404});
      if(status===202)return projectPendingResponse();
      if(deployment){const value=deployment as Deployment;await saveDeployment(id,"preview",value.revision,value.hash,"ready");}
      return NextResponse.redirect(await projectOwnerUrl(id,"preview"), { status: 307, headers: { "Cache-Control":"no-store", "Referrer-Policy":"no-referrer" } });
    } catch(error) { if(prepared)await abortProject(id,"preview").catch(()=>{});return projectErrorResponse(error instanceof Error ? error.message : "Could not start the isolated project"); }
  }
  try {
    return new Response(await readDraft(session.tenantId,id), { headers: { "Content-Type":"text/html; charset=utf-8", "Content-Security-Policy":gameContentSecurityPolicy, "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff", "Referrer-Policy":"no-referrer", "Permissions-Policy":"camera=(), microphone=(), geolocation=(), payment=(), usb=()" } });
  } catch { return new Response("Draft not found",{status:404}); }
}
