import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { db,queryOne } from '@/lib/db';
import { redactProtectedValues } from '@/lib/secrets';
import type { GenerationSnapshot } from '@/lib/generation-types';

export const dynamic='force-dynamic';
export async function GET(request:Request,context:{params:Promise<{id:string}>}) {
 const session=await getSession();if(!session)return NextResponse.json({error:'Unauthorized'},{status:401});
 const {id}=await context.params,jobId=new URL(request.url).searchParams.get('jobId');
 const valid=(value:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
 if(!valid(id)||jobId&&!valid(jobId))return NextResponse.json({error:'Not found'},{status:404});
 const owned=await queryOne('SELECT id FROM games WHERE id=$1 AND tenant_id=$2 AND (kind=\'game\' OR creator_user_id=$3)',[id,session.tenantId,session.userId]);
 if(!owned)return NextResponse.json({error:'Not found'},{status:404});
 // The same maximum lifetime as POST recovery. A network error never expires a job.
 await db.query("UPDATE generation_jobs SET status='failed',error='Generation worker expired',progress_message='Failed',finished_at=now() WHERE game_id=$1 AND status='running' AND created_at<now()-interval '60 minutes'",[id]);
 const snapshot=await queryOne<GenerationSnapshot&Record<string,unknown>>(`SELECT
   json_build_object('id',g.id,'title',g.title,'status',g.status,'publicSlug',g.public_slug,'draftRevision',g.draft_revision,'publishedRevision',g.published_revision) AS game,
   coalesce((SELECT json_agg(json_build_object('id',m.id::text,'role',m.role,'content',m.content,'createdAt',m.created_at) ORDER BY m.id) FROM messages m WHERE m.game_id=g.id AND m.tenant_id=g.tenant_id),'[]'::json) AS messages,
   (SELECT json_build_object('id',j.id,'status',j.status,'createdAt',j.created_at,'finishedAt',j.finished_at,'progress',j.progress_message,'heartbeatAt',j.heartbeat_at,'error',j.error)
      FROM generation_jobs j WHERE j.game_id=g.id AND ($4::uuid IS NULL OR j.id=$4)
      ORDER BY (j.status='running') DESC,j.created_at DESC LIMIT 1) AS job
   FROM games g WHERE g.id=$1 AND g.tenant_id=$2 AND (g.kind='game' OR g.creator_user_id=$3)`,[id,session.tenantId,session.userId,jobId]);
 if(!snapshot)return NextResponse.json({error:'Not found'},{status:404});
 if(snapshot.job?.error){
  const reference=redactProtectedValues(snapshot.job.error).match(/^\[([0-9a-f-]{36})\]/i)?.[1]??snapshot.job.id;
  snapshot.job.error=`Generation failed. Reference: ${reference}`;
 }
 return NextResponse.json(snapshot,{headers:{'Cache-Control':'no-store'}});
}
