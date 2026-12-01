import { Pool } from 'pg';
const pool=new Pool({connectionString:process.env.DATABASE_URL});
try {
 if(!process.env.PROJECT_RUNNER_TOKEN)throw new Error('Run inside the configured platform app container');
 const rows=(await pool.query("SELECT id FROM games WHERE kind='project' AND status='published' ORDER BY created_at")).rows;
 let completed=0;
 for(const {id}of rows) {
  const response=await fetch(`http://127.0.0.1:${process.env.PORT??3000}/api/internal/projects/${id}/migrate`,{method:'POST',headers:{Authorization:`Bearer ${process.env.PROJECT_RUNNER_TOKEN}`},signal:AbortSignal.timeout(300000)});
  const result=await response.json();if(!response.ok)throw new Error(`Project ${id}: ${result.error}`);
  console.log(`Migrated published project ${++completed}/${rows.length}: ${id}`);
 }
 console.log(`Published project migration complete (${completed}). Drafts and original legacy files retained.`);
}finally{await pool.end();}
