import { NextResponse } from 'next/server';
import { transaction } from '@/lib/db';
import { config } from '@/lib/config';
import { equalSecret } from '../../../../../../../services/project-runner/protocol.mjs';
import { readProjectArtifact,snapshotProject } from '@/lib/projects/files';
import { prepareProjectDeployment,saveDeployment } from '@/lib/projects/deployment';
import { activateProject,finalizeProject,abortProject } from '@/lib/projects/runner';

export const maxDuration=300;
// Deployment-only recovery: migrate the committed publication, never the draft.
export async function POST(request:Request,context:{params:Promise<{id:string}>}) {
 if(!equalSecret(request.headers.get('authorization')?.replace(/^Bearer /,''),config.projectRunnerToken()))return NextResponse.json({error:'Unauthorized'},{status:401});
 const {id}=await context.params;let prepared=false,committed=false;
 try {
  const result=await transaction(async client=>{
   const row=(await client.query<{tenantId:string;slug:string;revision:number;artifact:string}>(`SELECT g.tenant_id AS "tenantId",g.public_slug AS slug,g.published_revision AS revision,v.artifact_path AS artifact FROM games g JOIN game_versions v ON v.game_id=g.id AND v.revision=g.published_revision WHERE g.id=$1 AND g.kind='project' AND g.status='published' FOR UPDATE OF g`,[id])).rows[0];
   if(!row)return null;
   if((await client.query("SELECT id FROM generation_jobs WHERE game_id=$1 AND status='running'",[id])).rowCount)throw new Error('A project generation is still running; retry after it finishes');
   const files=await readProjectArtifact(row.artifact);
   const deployment=await prepareProjectDeployment(row.tenantId,id,'published',row.revision,files);prepared=true;
   const artifact=await snapshotProject(row.tenantId,id,row.slug,row.revision,files);
   await client.query('UPDATE game_versions SET artifact_path=$3,sha256=$4 WHERE game_id=$1 AND revision=$2',[id,row.revision,artifact.artifactPath,artifact.sha256]);
   await activateProject(id,'published');
   return {revision:row.revision,hash:deployment.hash};
  });
  committed=true;
  if(!result)return NextResponse.json({skipped:true});
  await finalizeProject(id,'published');await saveDeployment(id,'published',result.revision,result.hash,'ready');
  return NextResponse.json({ok:true,revision:result.revision});
 }catch(error){if(prepared&&!committed)await abortProject(id,'published').catch(()=>{});return NextResponse.json({error:error instanceof Error?error.message:'Migration failed'},{status:503});}
}
