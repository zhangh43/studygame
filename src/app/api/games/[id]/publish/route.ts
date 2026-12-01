import { NextResponse } from "next/server";
import { getSession,isTrustedMutation } from "@/lib/auth";
import { transaction } from "@/lib/db";
import { snapshotPublishedGame } from "@/lib/game-files";
import { ensureProjectWorkspace,readProjectFiles,snapshotProject } from "@/lib/projects/files";
import { prepareProjectDeployment,saveDeployment } from "@/lib/projects/deployment";
import { activateProject,finalizeProject,abortProject,stopProject,projectOrigin } from "@/lib/projects/runner";
import { logError } from "@/lib/logging";
type GameRow={id:string;kind:"game"|"project";slug:string;revision:number;status:string};
export const maxDuration=300;
export async function POST(request:Request,context:{params:Promise<{id:string}>}) {
  if(!isTrustedMutation(request))return NextResponse.json({error:"Untrusted origin"},{status:403});
  const session=await getSession();if(!session)return NextResponse.json({error:"Unauthorized"},{status:401});
  const {id}=await context.params;
  let prepared=false,committed=false,revision=0,hash="";
  try {
    const result=await transaction(async client=>{
      const game=(await client.query<GameRow>(`SELECT id,kind,status,public_slug AS slug,draft_revision AS revision FROM games WHERE id=$1 AND tenant_id=$2 AND (kind='game' OR creator_user_id=$3) FOR UPDATE`,[id,session.tenantId,session.userId])).rows[0];
      if(!game)return {status:404,body:{error:"Project or game not found"}};
      if((await client.query("SELECT id FROM generation_jobs WHERE game_id=$1 AND status='running'",[id])).rowCount)return {status:409,body:{error:"Wait for the current generation to finish before publishing."}};
      let artifact;
      if(game.kind==='project') {
        await projectOrigin(id,"published");
        await ensureProjectWorkspace(session.tenantId,id);
        const files=await readProjectFiles(session.tenantId,id);
        await prepareProjectDeployment(session.tenantId,id,"published",game.revision,files);prepared=true;
        artifact=await snapshotProject(session.tenantId,id,game.slug,game.revision,files);
      } else artifact=await snapshotPublishedGame(session.tenantId,id,game.slug,game.revision);
      await client.query(`INSERT INTO game_versions(tenant_id,game_id,revision,artifact_path,sha256) VALUES ($1,$2,$3,$4,$5) ON CONFLICT(game_id,revision) DO UPDATE SET artifact_path=EXCLUDED.artifact_path,sha256=EXCLUDED.sha256`,[session.tenantId,id,game.revision,artifact.artifactPath,artifact.sha256]);
      await client.query(`UPDATE games SET status='published',published_revision=$1,updated_at=now() WHERE id=$2 AND tenant_id=$3`,[game.revision,id,session.tenantId]);
      revision=game.revision;hash=artifact.sha256;
      if(prepared)await activateProject(id,"published");
      return {status:200,body:{ok:true,url:`/${game.kind==='project'?'project':'play'}/${game.slug}`}};
    });
    committed=true;
    if(prepared) {
      // Keep rollback data until PostgreSQL commits. A failed commit can restore
      // the previous code and database; final cleanup is safe to retry later.
      await finalizeProject(id,"published").catch(error=>logError("project.finalize_pending",error,{projectId:id}));
      await saveDeployment(id,"published",revision,hash,"ready").catch(error=>logError("project.metadata_pending",error,{projectId:id}));
    }
    return NextResponse.json(result.body,{status:result.status});
  } catch(error) {
    if(prepared&&!committed)await abortProject(id,"published").catch(failure=>logError("project.rollback_failed",failure,{projectId:id}));
    return NextResponse.json({error:error instanceof Error?error.message:"Could not publish"},{status:422});
  }
}
export async function DELETE(request:Request,context:{params:Promise<{id:string}>}) {
  if(!isTrustedMutation(request))return NextResponse.json({error:"Untrusted origin"},{status:403});
  const session=await getSession();if(!session)return NextResponse.json({error:"Unauthorized"},{status:401});
  const {id}=await context.params;let stopped=false,wasPublished=false;
  try {
    const result=await transaction(async client=>{
      const game=(await client.query<GameRow>(`SELECT id,kind,status FROM games WHERE id=$1 AND tenant_id=$2 AND (kind='game' OR creator_user_id=$3) FOR UPDATE`,[id,session.tenantId,session.userId])).rows[0];
      if(!game)return false;
      wasPublished=game.status==='published';
      if(game.kind==='project'){await stopProject(id,"published");stopped=true;}
      await client.query("UPDATE games SET status='draft',updated_at=now() WHERE id=$1",[id]);return true;
    });
    if(stopped)await saveDeployment(id,"published",0,"","stopped").catch(()=>{});
    return NextResponse.json(result?{ok:true}:{error:"Not found"},{status:result?200:404});
  }catch(error){if(stopped&&wasPublished)await activateProject(id,"published").then(()=>finalizeProject(id,"published")).catch(()=>{});return NextResponse.json({error:error instanceof Error?error.message:"Could not unpublish"},{status:503});}
}
