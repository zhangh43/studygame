import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { ownedProject } from "@/lib/projects/deployment";
import { reconcilePublishedProject } from "@/lib/projects/published";
import { projectOwnerUrl } from "@/lib/projects/runner";
import { projectErrorResponse } from "@/lib/projects/response";
export const dynamic="force-dynamic";
export async function GET(_request:Request,context:{params:Promise<{id:string}>}) {
 const session=await getSession();if(!session)return new Response("Unauthorized",{status:401});
 const {id}=await context.params,project=await ownedProject(id,session.userId,session.tenantId);
 if(!project||project.status!=="published")return new Response("Published project not found",{status:404});
 try{if(!await reconcilePublishedProject(id))return projectErrorResponse("Republish the project to start its isolated application.");return NextResponse.redirect(await projectOwnerUrl(id,"published"),{status:307,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});}catch(error){return projectErrorResponse(error instanceof Error?error.message:"Could not open project");}
}
