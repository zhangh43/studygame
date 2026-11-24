import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { ownedProject } from "@/lib/projects/deployment";
import { ensureProjectWorkspace,readProjectFiles,sourceHash } from "@/lib/projects/files";
export const dynamic="force-dynamic";
export async function GET(_request:Request,context:{params:Promise<{id:string}>}) {
  const session=await getSession();if(!session)return NextResponse.json({error:"Unauthorized"},{status:401});
  const {id}=await context.params;
  if(!await ownedProject(id,session.userId,session.tenantId))return NextResponse.json({error:"Project not found"},{status:404});
  await ensureProjectWorkspace(session.tenantId,id);
  const files=await readProjectFiles(session.tenantId,id);
  return NextResponse.json({files,hash:sourceHash(files),stack:"node24-sqlite"},{headers:{"Cache-Control":"no-store"}});
}
