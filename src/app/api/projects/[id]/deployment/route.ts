import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { ownedProject } from "@/lib/projects/deployment";
export const dynamic="force-dynamic";
export async function GET(_request:Request,context:{params:Promise<{id:string}>}) {
  const session=await getSession();if(!session)return NextResponse.json({error:"Unauthorized"},{status:401});
  const {id}=await context.params;if(!await ownedProject(id,session.userId,session.tenantId))return NextResponse.json({error:"Not found"},{status:404});
  return NextResponse.json({deployments:(await db.query(`SELECT environment,revision,status,error,updated_at AS "updatedAt" FROM project_deployments WHERE project_id=$1`,[id])).rows},{headers:{"Cache-Control":"no-store"}});
}
