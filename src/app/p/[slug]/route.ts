import { NextResponse } from "next/server";
import { queryOne } from "@/lib/db";
import { reconcilePublishedProject } from "@/lib/projects/published";
import { projectOrigin } from "@/lib/projects/runner";
import { projectErrorResponse } from "@/lib/projects/response";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(_request:Request,context:{params:Promise<{slug:string}>}) {
  const {slug}=await context.params;
  const project=await queryOne<{id:string}>("SELECT id FROM games WHERE public_slug=$1 AND kind='project' AND status='published'",[slug]);
  if(!project)return new Response("Project not found",{status:404});
  try{if(!await reconcilePublishedProject(project.id))return projectErrorResponse("The creator must republish this project to start its isolated application.");return NextResponse.redirect(await projectOrigin(project.id,"published"),{status:307,headers:{"Cache-Control":"no-store"}});}catch{return projectErrorResponse("Isolated project hosting has not been configured.");}
}
