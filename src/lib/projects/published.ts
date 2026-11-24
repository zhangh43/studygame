import { transaction } from "@/lib/db";
import { activateProject,finalizeProject,abortProject,runnerJson,type Deployment } from "@/lib/projects/runner";
// Reconcile a prepared runtime only against committed platform metadata. This
// lock serializes recovery with unpublish/delete; a stale GET cannot republish.
export async function reconcilePublishedProject(id:string) {
 return transaction(async client=>{
  const project=(await client.query<{revision:number;hash:string}>(`SELECT g.published_revision AS revision,v.sha256 AS hash FROM games g JOIN game_versions v ON v.game_id=g.id AND v.revision=g.published_revision WHERE g.id=$1 AND g.kind='project' AND g.status='published' FOR UPDATE OF g`,[id])).rows[0];
  if(!project)return false;
  let status=await runnerJson<Deployment|null>(`/v1/status/${id}/published`);
  if(!status)return false;
  if(status.pending&&(status.revision!==project.revision||status.hash!==project.hash)){await abortProject(id,"published");status=await runnerJson<Deployment|null>(`/v1/status/${id}/published`);}
  if(!status||status.revision!==project.revision||status.hash!==project.hash)return false;
  if(!status.enabled||status.pending){await activateProject(id,"published");await finalizeProject(id,"published");}
  return true;
 });
}
